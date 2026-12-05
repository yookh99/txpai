"""Pixel-art "TOAST TYCOON" music-video renderer.

Draws each frame at low resolution with PIL (crisp pixel font, no antialias),
pipes raw frames to ffmpeg which upscales with nearest-neighbour and muxes the
music track produced by music.py.

usage: python video.py main|shorts AUDIO_PREFIX FONT_DIR OUT.mp4
"""
import json, math, subprocess, sys, os
from PIL import Image, ImageDraw, ImageFont

FPS = 30
P = dict(  # PICO-8-ish palette
    ink=(0, 0, 0), navy=(29, 43, 83), plum=(126, 37, 83), dgreen=(0, 135, 81), brown=(171, 82, 54),
    dgray=(95, 87, 79), lgray=(194, 195, 199), white=(255, 241, 232), red=(255, 0, 77), orange=(255, 163, 0),
    yellow=(255, 236, 39), green=(0, 228, 54), blue=(41, 173, 255), lav=(131, 118, 156), pink=(255, 119, 168),
    peach=(255, 204, 170), grill=(34, 32, 52), tile=(41, 54, 111), bread=(255, 236, 214), gold=(244, 184, 96),
    toast=(199, 125, 58), glove=(20, 20, 28),
)
RAINBOW = ['red', 'orange', 'yellow', 'green', 'blue', 'pink']


def lerp(a, b, t): return a + (b - a) * t
def ease(t): t = max(0.0, min(1.0, t)); return t * t * (3 - 2 * t)
def h(n):  # deterministic hash -> [0,1)
    n = (n * 374761393 + 668265263) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return (n ^ (n >> 16)) / 2 ** 32


class R:
    def __init__(self, mode, tl, fonts):
        self.mode, self.tl = mode, tl
        self.W, self.H = (320, 180) if mode == 'main' else (180, 320)
        self.f11 = ImageFont.truetype(os.path.join(fonts, 'Galmuri11.ttf'), 11)
        self.f11b = ImageFont.truetype(os.path.join(fonts, 'Galmuri11-Bold.ttf'), 11)
        self.f22 = ImageFont.truetype(os.path.join(fonts, 'Galmuri11-Bold.ttf'), 22)
        self.f33 = ImageFont.truetype(os.path.join(fonts, 'Galmuri11-Bold.ttf'), 33)
        self.beat = 60 / tl['bpm']
        if mode == 'main':
            self.L = dict(hud=0, rail=(14, 36), grid=(78, 62, 242, 126), cap=(4, 146, 316, 178), shake=1)
        else:
            self.L = dict(hud=28, rail=(42, 66), grid=(14, 168, 166, 236), cap=(4, 74, 176, 124), shake=1)

    # ---------------------------------------------------------------- helpers
    def text(self, d, xy, s, font, fill, outline='ink', anchor='la'):
        x, y = xy
        if outline:
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)):
                d.text((x + dx, y + dy), s, font=font, fill=P[outline], anchor=anchor)
        d.text((x, y), s, font=font, fill=P[fill] if isinstance(fill, str) else fill, anchor=anchor)

    def wrap(self, s, font, maxw):
        words, lines, cur = s.split(' '), [], ''
        for w in words:
            t = (cur + ' ' + w).strip()
            if font.getlength(t) <= maxw or not cur:
                cur = t
            else:
                lines.append(cur); cur = w
        lines.append(cur)
        return lines

    def section(self, t):
        for s in self.tl['sections']:
            if s['start'] <= t < s['end']:
                return s
        return self.tl['sections'][-1]

    # ---------------------------------------------------------------- scene parts
    def background(self, d, t, scene, b):
        W, H = self.W, self.H
        if scene == 'fever':
            ci = int(t / self.beat)
            d.rectangle([0, 0, W, H], fill=P['plum'])
            off = int(t * 40) % 16
            for x in range(-H, W + H, 16):
                d.polygon([(x + off, 0), (x + off + 8, 0), (x + off + 8 - H, H), (x + off - H, H)], fill=P[RAINBOW[(x // 16 + ci) % 6]] if (x // 16) % 3 == 0 else P['plum'])
        elif scene == 'rap':
            d.rectangle([0, 0, W, H], fill=P['ink'])
            cx = W / 2 + math.sin(t * 2) * W * 0.3
            d.polygon([(cx - 6, 0), (cx + 6, 0), (cx + 50, H), (cx - 50, H)], fill=(40, 36, 60))
        else:
            d.rectangle([0, 0, W, H], fill=P['navy'])
            for y in range(0, H, 12):
                d.line([(0, y), (W, y)], fill=P['tile'])
            for y in range(0, H, 12):
                for x in range((y // 12 % 2) * 6, W, 12):
                    d.line([(x, y), (x, y + 11)], fill=P['tile'])
            if scene == 'build' and int(t * 4) % 2 == 0:
                d.rectangle([0, 0, W, H], outline=P['red'], width=2)

    def hud(self, d, t, b):
        W, y = self.W, self.L['hud']
        d.rectangle([0, y, W, y + 12], fill=P['ink'])
        prog = min(1.0, t / (self.tl['duration'] - 3))
        score = int(10_000_000 * ease(prog) ** 1.5)
        if self.mode == 'main':
            self.text(d, (3, y + 1), 'TOAST TYCOON', self.f11b, 'yellow', outline=None)
            self.text(d, (W - 3, y + 1), f'VIEWS {score:,}', self.f11, 'white', outline=None, anchor='ra')
            self.rec(d, t, (120, y + 2))
        else:
            self.text(d, (3, y + 1), f'VIEWS {score:,}', self.f11, 'white', outline=None)
            self.rec(d, t, (W - 34, y + 2))

    def rec(self, d, t, xy):
        pd = self.tl.get('powerdown') or 1e9
        if t < pd - 3.5 and int(t * 2) % 2 == 0:
            d.ellipse([xy[0], xy[1] + 2, xy[0] + 5, xy[1] + 7], fill=P['red'])
        self.text(d, (xy[0] + 8, xy[1] - 1), 'REC', self.f11, 'white' if t < pd - 3.5 else 'dgray', outline=None)

    def banner_shorts(self, d, t):
        W = self.W
        d.rectangle([0, 0, W, 27], fill=P['yellow'])
        d.rectangle([0, 27, W, 28], fill=P['ink'])
        self.text(d, (W // 2, 2), '♪ 찾았다 내 사수님', self.f11b, 'ink', outline=None, anchor='ma')
        self.text(d, (W // 2, 15), '1300만뷰 토스트 알바생 응원송', self.f11, 'plum', outline=None, anchor='ma')

    def rail(self, d, t, b, scene):
        y0, y1 = self.L['rail']
        W = self.W
        d.rectangle([0, y0 + 2, W, y0 + 3], fill=P['lgray'])
        bells = [x for x in self.tl['bells'] if x <= t]
        n = 3 + len(bells) * 2 + int(b // 2) + (int(t / self.beat) if scene in ('fever', 'build') else 0)
        n = min(n, 40)
        spacing = 15 if scene not in ('fever', 'build') else 11
        visible = W // spacing + 1
        for i in range(min(n, visible)):
            x = W - 14 - i * spacing
            k = n - i
            drop = 0
            if i == 0 and bells and t - bells[-1] < 0.3:
                drop = int((1 - (t - bells[-1]) / 0.3) * 12)
            sway = int(math.sin(t * 6 + k) * 1) if scene == 'fever' else 0
            yy = y0 + 4 - drop
            d.rectangle([x + sway, yy, x + 11 + sway, y1 - 6], fill=P['white'], outline=P['lgray'])
            for ly in range(yy + 4, y1 - 8, 3):
                d.line([(x + 2 + sway, ly), (x + 2 + sway + 3 + int(h(k * 7 + ly) * 5), ly)], fill=P['dgray'])
        if bells and t - bells[-1] < 0.8:
            self.text(d, (W - 40, y1 - 4), '띵동!', self.f11b, 'yellow')

    def griddle(self, d, t, b, scene, speed):
        x0, y0, x1, y1 = self.L['grid']
        d.rectangle([x0 - 4, y0 - 4, x1 + 4, y1 + 6], fill=P['lgray'])
        d.rectangle([x0 - 4, y1 + 3, x1 + 4, y1 + 6], fill=P['dgray'])
        d.rectangle([x0, y0, x1, y1], fill=P['grill'])
        for gx in range(x0 + 3, x1, 6):
            d.line([(gx, y0 + 1), (gx, y1 - 1)], fill=(44, 42, 66))
        cols, rows = 3, 2
        cw, rh = (x1 - x0) / cols, (y1 - y0) / rows
        self.slots = []
        for r in range(rows):
            for c in range(cols):
                i = r * cols + c
                cx, cy = x0 + cw * (c + 0.5), y0 + rh * (r + 0.5)
                self.slots.append((cx, cy))
                period = 8 * self.beat / speed
                ph = ((b * 4 * self.beat / speed) / period + i / 6.0) % 1.0  # 0..1 cook cycle
                sz = int(min(cw, rh) * 0.34)
                if i in (1, 4):  # egg slots
                    if ph < 0.1: continue
                    d.ellipse([cx - sz - 2, cy - sz + 1, cx + sz + 2, cy + sz - 1], fill=P['white'])
                    yk = 3 if ph < 0.7 else 2
                    d.ellipse([cx - yk, cy - yk, cx + yk, cy + yk], fill=P['orange'])
                else:
                    if ph < 0.08: continue
                    col = P['bread'] if ph < 0.35 else P['gold'] if ph < 0.65 else P['toast']
                    flip = 0.62 < ph < 0.68
                    hh = 1 if flip else sz
                    d.rectangle([cx - sz, cy - hh, cx + sz, cy + hh], fill=col, outline=P['brown'])
                    if not flip and ph >= 0.35:
                        d.line([(cx - sz + 2, cy), (cx + sz - 2, cy)], fill=P['brown'])
                # sizzle
                for k in range(3):
                    seed = int(t * 8) * 31 + i * 7 + k
                    px = cx + (h(seed) - 0.5) * sz * 2
                    py = cy - sz - ((t * 8 + k / 3) % 1.0) * 8
                    d.point((px, py), fill=P['white'])

    def hands(self, d, t, b, scene, speed):
        W, H = self.W, self.H
        if not getattr(self, 'slots', None): return
        beat_f = t / self.beat * speed
        bi = int(beat_f); fr = beat_f - bi
        # left hand visits left-side slots, right hand (sauce) visits right-side slots
        lseq, rseq = [0, 3, 1, 4], [2, 5, 1, 4]
        def pos(seq, base):
            a = self.slots[seq[bi % len(seq)]]; c = self.slots[seq[(bi + 1) % len(seq)]]
            e = ease(min(1, fr * 2.2))
            return lerp(a[0], c[0], e), lerp(a[1], c[1], e)
        shake = 1 if scene == 'fever' else 0
        lx, ly = pos(lseq, 0)
        rx, ry = pos(rseq, 1)
        lx, rx = min(lx, (self.L['grid'][0] + self.L['grid'][2]) / 2 - 4), max(rx, (self.L['grid'][0] + self.L['grid'][2]) / 2 + 4)
        # arms from bottom corners
        for (hx, hy, side) in ((lx - 3, ly + 4, -1), (rx + 3, ry + 4, 1)):
            bx = W * (0.18 if side < 0 else 0.82)
            d.polygon([(bx - 9, H), (bx + 9, H), (hx + 5, hy + 6), (hx - 5, hy + 6)], fill=P['navy'] if scene != 'rap' else P['plum'], outline=P['ink'])
        # left hand: clear glove + spatula
        d.rectangle([lx - 9, ly + 1, lx + 1, ly + 9], fill=P['peach'], outline=P['ink'])
        d.rectangle([lx - 8, ly + 2, lx - 6, ly + 8], fill=(255, 225, 205))
        d.line([(lx + 1, ly + 4), (lx + 8, ly - 2)], fill=P['lgray'], width=2)
        # right hand: black glove + red sauce bottle
        d.rectangle([rx - 1, ry + 1, rx + 9, ry + 9], fill=P['glove'], outline=P['lgray'])
        d.rectangle([rx + 1, ry - 10, rx + 7, ry + 2], fill=P['red'], outline=P['ink'])
        d.rectangle([rx + 3, ry - 13, rx + 5, ry - 10], fill=P['white'])
        if fr > 0.4:  # squeeze zigzag
            for k in range(5):
                d.point((rx + 4 + (k % 2) * 2 - 1, ry - 14 - k), fill=P['yellow'])
        # glove-change sparkle every 8 beats
        if bi % 8 == 7 and fr < 0.5:
            self.text(d, (lx - 14, ly - 12), '장갑 교체!', self.f11, 'green')

    def popups(self, d, t, scene):
        if scene != 'fever': return
        hits = self.tl['hits']
        labels = ['PERFECT!', 'COMBO!', '+3인분', 'GREAT!', '사수님!', 'x2!']
        for i, ht in enumerate(hits):
            if 0 <= t - ht < 0.45 and i % 4 == 0:
                a = (t - ht) / 0.45
                x = 20 + h(i) * (self.W - 80)
                y = self.L['grid'][1] - 6 - a * 14
                self.text(d, (int(x), int(y)), labels[(i // 4) % len(labels)], self.f11b, RAINBOW[(i // 4) % 6])
        combo = sum(1 for x in hits if x <= t)
        cx = self.W - 4
        cy = self.L['grid'][3] - 6 if self.mode == 'main' else self.L['grid'][1] - 22
        self.text(d, (cx, cy), f'COMBO x{combo}', self.f11b, 'yellow', anchor='ra')

    def coins(self, d, t, scene, sec):
        if scene != 'rap': return
        for k in range(24):
            x = h(k) * self.W
            y = ((t - sec['start']) * (30 + h(k + 99) * 40) + h(k + 7) * self.H) % (self.H + 10) - 10
            d.ellipse([x, y, x + 6, y + 6], fill=P['yellow'], outline=P['orange'])
            d.line([(x + 3, y + 1), (x + 3, y + 5)], fill=P['orange'])
        self.text(d, (self.W // 2, self.L['grid'][1] - 22), 'BONUS STAGE', self.f11b, 'yellow', anchor='ma')

    def banners(self, d, t, sec):
        name, scene = sec['name'], sec['scene']
        dt = t - sec['start']
        msg = {'verse1': 'STAGE 1  새벽 오픈', 'pre': '⚠ 주문 폭주 ⚠', 'chorus': 'FEVER TIME!',
               'verse2': 'STAGE 2  4년차의 내공', 'bridge': None, 'outro': 'LAST ORDER'}.get(name)
        if msg and dt < 1.6:
            y = 40 if self.mode == 'main' else self.L['grid'][1] - 40
            slide = int((1 - ease(dt / 0.25)) * self.W) if dt < 0.25 else int(-ease((dt - 1.3) / 0.3) * self.W) if dt > 1.3 else 0
            d.rectangle([0, y - 3, self.W, y + 15], fill=P['ink'])
            self.text(d, (self.W // 2 + slide, y), msg, self.f11b, 'red' if name == 'pre' else 'yellow', anchor='ma')

    def caption(self, d, t):
        cap = None
        for c in self.tl['captions']:
            if c['start'] <= t < c['end']:
                cap = c
        x0, y0, x1, y1 = self.L['cap']
        if cap is None:
            return
        if cap['kind'] == 'hook':
            # big word-by-word stomp
            shown = [w for w in cap['words'] if w['t'] <= t]
            cy = self.L['grid'][1] - 4 if self.mode == 'main' else 128
            line1 = ' '.join(w['w'] for w in shown if not w['w'].startswith('('))
            font = self.f22
            if line1:
                last = shown[-1]['t']
                pop = 1 if t - last < 0.08 else 0
                self.text(d, (self.W // 2, cy - pop * 2), line1, font, 'yellow' if self.mode == 'main' else 'white', anchor='ma')
            if any(w['w'].startswith('(') for w in shown):
                self.text(d, (self.W // 2, cy + 24), '(사수님!)', self.f11b, 'pink', anchor='ma')
            # also keep a small subtitle line in caption box
            d.rectangle([x0, y0, x1, y1], fill=P['ink'], outline=P['yellow'])
            self.text(d, ((x0 + x1) // 2, y0 + (y1 - y0) // 2 - 6), cap['text'], self.f11b, 'yellow', outline=None, anchor='ma')
            return
        d.rectangle([x0, y0, x1, y1], fill=P['ink'], outline=P['white'] if cap['kind'] != 'rap' else P['yellow'])
        lines = self.wrap(cap['text'], self.f11b, x1 - x0 - 8)
        total_chars = sum(len(l) for l in lines)
        vs, ve = cap.get('vstart', cap['start']), cap.get('vend', cap['end'])
        prog = 1.0 if ve <= vs else max(0.0, min(1.0, (t - vs) / (ve - vs)))
        lit = int(round(prog * total_chars))
        lh = 13
        ytop = y0 + ((y1 - y0) - lh * len(lines)) // 2 + 1
        for li, line in enumerate(lines):
            w = self.f11b.getlength(line)
            x = (x0 + x1) / 2 - w / 2
            y = ytop + li * lh
            d.text((x, y), line, font=self.f11b, fill=P['white'])
            k = max(0, min(len(line), lit))
            if k:
                d.text((x, y), line[:k], font=self.f11b, fill=P['yellow'])
            lit -= len(line)

    def title(self, d, t, sec):
        W, H = self.W, self.H
        d.rectangle([0, 0, W, H], fill=P['navy'])
        for k in range(40):  # stars
            if (int(t * 3) + k) % 5:
                d.point((h(k) * W, h(k + 50) * H), fill=P['lav'])
        cy = H // 2 - (34 if self.mode == 'main' else 60)
        bob = int(math.sin(t * 2 * math.pi / self.beat) * 2)
        # toast sprite
        tx, ty = W // 2, cy - 2 + bob
        d.rounded_rectangle([tx - 16, ty - 26, tx + 16, ty + 4], radius=6, fill=P['gold'], outline=P['brown'])
        d.rectangle([tx - 12, ty - 18, tx + 12, ty + 1], fill=P['bread'])
        d.point((tx - 5, ty - 10), fill=P['ink']); d.point((tx + 5, ty - 10), fill=P['ink'])
        d.line([(tx - 3, ty - 6), (tx + 3, ty - 6)], fill=P['red'])
        self.text(d, (W // 2, cy + 10), 'TOAST', self.f22, 'yellow', anchor='ma')
        self.text(d, (W // 2, cy + 32), 'TYCOON', self.f22, 'orange', anchor='ma')
        self.text(d, (W // 2, cy + 58), '♪ 찾았다 내 사수님', self.f11b, 'white', anchor='ma')
        if int(t * 2) % 2 == 0:
            self.text(d, (W // 2, cy + 76), 'PRESS START', self.f11, 'pink', anchor='ma')

    def ending(self, d, t, pd):
        W, H = self.W, self.H
        d.rectangle([0, 0, W, H], fill=P['ink'])
        a = t - pd
        if a < 0.5:  # CRT collapse
            k = 1 - a / 0.5
            hh = max(1, int(H * 0.5 * k * k))
            d.rectangle([0, H // 2 - hh // 2, W, H // 2 + hh // 2], fill=P['white'])
            return
        if a < 0.8:
            r = int((0.8 - a) / 0.3 * 6)
            d.rectangle([W // 2 - r * 4, H // 2, W // 2 + r * 4, H // 2 + 1], fill=P['white'])
            return
        if a > 1.2:
            cy = H // 2 - 30
            self.text(d, (W // 2, cy), 'GAME CLEAR', self.f22, 'yellow', anchor='ma')
            self.text(d, (W // 2, cy + 28), '오늘도 일하는 모든 분들,', self.f11b, 'white', anchor='ma')
            self.text(d, (W // 2, cy + 42), '당신이 누군가의 사수님입니다', self.f11b, 'white', anchor='ma')
            self.text(d, (W // 2, cy + 64), '※ AI를 활용해 제작했습니다', self.f11, 'dgray', anchor='ma')

    # ---------------------------------------------------------------- frame
    def frame(self, t):
        im = Image.new('RGB', (self.W, self.H))
        d = ImageDraw.Draw(im)
        d.fontmode = '1'
        sec = self.section(t)
        scene = sec['scene']
        b = t / self.tl['bar']
        pd = self.tl.get('powerdown')
        if pd and t >= pd:
            self.ending(d, t, pd)
            return im
        if scene == 'title' and self.mode == 'main' and t < sec['start'] + 2 * self.tl['bar']:
            self.title(d, t, sec)
            self.caption(d, t)
            return im
        speed = {'fever': 2.0, 'build': 1.5, 'rap': 1.0}.get(scene, 1.0)
        self.background(d, t, scene, b)
        self.coins(d, t, scene, sec)
        self.rail(d, t, b, scene)
        self.griddle(d, t, b, scene, speed)
        self.hands(d, t, b, scene, speed)
        self.popups(d, t, scene)
        self.banners(d, t, sec)
        self.hud(d, t, b)
        if self.mode == 'shorts':
            self.banner_shorts(d, t)
        self.caption(d, t)
        # screen shake on chorus downbeats
        if scene == 'fever':
            for ht in self.tl['hits']:
                if 0 <= t - ht < 0.05:
                    im = im.transform(im.size, Image.AFFINE, (1, 0, 0, 0, 1, -1))
                    break
        return im


def main():
    mode, prefix, fonts, out = sys.argv[1:5]
    tl = json.load(open(prefix + '.timeline.json'))
    r = R(mode, tl, fonts)
    scale = 6
    W, H = r.W * scale, r.H * scale
    n = int(tl['duration'] * FPS)
    cmd = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{r.W}x{r.H}', '-r', str(FPS),
           '-i', '-', '-i', prefix + '.wav', '-vf', f'scale={W}:{H}:flags=neighbor', '-c:v', 'libx264', '-preset', 'medium',
           '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for i in range(n):
        p.stdin.write(r.frame(i / FPS).tobytes())
    p.stdin.close()
    p.wait()
    print('wrote', out, n, 'frames')


if __name__ == '__main__':
    main()
