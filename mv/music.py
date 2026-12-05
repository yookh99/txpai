"""8-bit city-pop chiptune generator for "찾았다 내 사수님 (Toast Tycoon)".

Builds an arrangement from shared sections, synthesizes instruments with numpy,
places gTTS vocal lines on the grid, and writes:
  <out>.wav            stereo 44.1k mix
  <out>.timeline.json  captions / sections / beat events for the video renderer

usage: python music.py main|shorts OUT_PREFIX CACHE_DIR
"""
import json, os, subprocess, sys, hashlib, wave
import numpy as np

SR = 44100
BPM = 124
BEAT = 60.0 / BPM
STEP = BEAT / 4            # 16th note
BAR = BEAT * 4
rng = np.random.default_rng(7)

NOTE = {'C': 0, 'C#': 1, 'D': 2, 'D#': 3, 'E': 4, 'F': 5, 'F#': 6, 'G': 7, 'G#': 8, 'A': 9, 'A#': 10, 'B': 11}


def midi(n):
    name, octv = n[:-1], int(n[-1])
    return 12 * (octv + 1) + NOTE[name]


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


CHORDS = {
    'F': ['F', 'A', 'C', 'E'], 'Em': ['E', 'G', 'B', 'D'], 'Dm': ['D', 'F', 'A', 'C'],
    'G': ['G', 'B', 'D', 'F'], 'Am': ['A', 'C', 'E', 'G'], 'C': ['C', 'E', 'G', 'B'],
    'C7': ['C', 'E', 'G', 'A#'],
}

# ---------------------------------------------------------------- synths

def env(n, a=0.004, r=0.02, decay=None):
    e = np.ones(n)
    na, nr = min(int(a * SR), n), min(int(r * SR), n)
    if na: e[:na] = np.linspace(0, 1, na)
    if nr: e[-nr:] *= np.linspace(1, 0, nr)
    if decay:
        e *= np.exp(-np.arange(n) / (decay * SR))
    return e


def pulse(f, dur, duty=0.5, vib=0.0, a=0.004, r=0.03, decay=None):
    n = int(dur * SR)
    t = np.arange(n) / SR
    ff = f * (1 + vib * np.sin(2 * np.pi * 5.5 * t) * np.clip((t - 0.12) * 4, 0, 1))
    ph = np.cumsum(ff / SR) % 1.0
    return np.where(ph < duty, 1.0, -1.0) * env(n, a, r, decay)


def tri(f, dur, r=0.02):
    n = int(dur * SR)
    ph = (np.arange(n) * f / SR) % 1.0
    w = 4 * np.abs(ph - 0.5) - 1
    w = np.round(w * 7) / 7          # 4-bit stair-step like the NES triangle
    return w * env(n, 0.002, r)


def noise(dur, hold=1, decay=0.05):
    n = int(dur * SR)
    x = rng.uniform(-1, 1, n // hold + 1).repeat(hold)[:n]
    return x * env(n, 0.001, 0.005, decay)


def kick():
    n = int(0.16 * SR)
    t = np.arange(n) / SR
    f = 45 + 120 * np.exp(-t * 35)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 18)


def snare():
    s = noise(0.16, hold=2, decay=0.06) * 0.8
    t = np.arange(len(s)) / SR
    return s + 0.4 * np.sin(2 * np.pi * 190 * t) * np.exp(-t * 30)


def hat(open_=False):
    x = noise(0.18 if open_ else 0.035, hold=1, decay=0.08 if open_ else 0.012)
    return np.diff(x, prepend=0) * 0.5


def bell():
    """two-tone order bell: 띵-동"""
    out = np.zeros(int(0.9 * SR))
    for i, (f, st) in enumerate([(1318.5, 0.0), (1046.5, 0.22)]):
        n = int(0.65 * SR)
        t = np.arange(n) / SR
        tone = (np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * f * 2.76 * t)) * np.exp(-t * 6)
        s = int(st * SR)
        out[s:s + n] += tone
    return out * 0.5


def powerdown():
    n = int(1.2 * SR)
    t = np.arange(n) / SR
    f = 900 * np.exp(-t * 3)
    ph = np.cumsum(f / SR) % 1
    return np.where(ph < 0.5, 1, -1) * np.exp(-t * 2.5) * 0.4


# ---------------------------------------------------------------- vocals (gTTS)

def tts_wav(text, cache):
    key = hashlib.md5(text.encode()).hexdigest()[:12]
    mp3 = os.path.join(cache, key + '.mp3')
    wav = os.path.join(cache, key + '.wav')
    if not os.path.exists(wav):
        if not os.path.exists(mp3):
            from gtts import gTTS
            gTTS(text, lang='ko').save(mp3)
        # trim leading/trailing silence, mono 44.1k
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', mp3, '-af',
                        'silenceremove=start_periods=1:start_threshold=-45dB,areverse,'
                        'silenceremove=start_periods=1:start_threshold=-45dB,areverse',
                        '-ar', str(SR), '-ac', '1', wav], check=True)
    return wav


def load_wav(p):
    with wave.open(p) as w:
        return np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768


def fx(path, cache, tempo=1.0, pitch=1.0):
    """tempo: speed factor keeping pitch; pitch: resample factor (also keeps duration)."""
    key = f'{os.path.basename(path)}_{tempo:.3f}_{pitch:.3f}.wav'
    out = os.path.join(cache, key)
    if not os.path.exists(out):
        chain = []
        if pitch != 1.0:
            chain += [f'asetrate={int(SR * pitch)}', f'aresample={SR}']
            tempo = tempo / pitch
        t = tempo
        while t > 2.0:
            chain.append('atempo=2.0'); t /= 2.0
        while t < 0.5:
            chain.append('atempo=0.5'); t /= 0.5
        chain.append(f'atempo={t:.4f}')
        chain.append('highpass=f=110,acompressor=threshold=-18dB:ratio=4:attack=5:release=60')
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', path, '-af', ','.join(chain),
                        '-ar', str(SR), '-ac', '1', out], check=True)
    return load_wav(out)


# ---------------------------------------------------------------- song data
# lead patterns: list of bars; each bar list of (step, len16, note)
HOOK = [
    [(0, 3, 'C6'), (3, 3, 'A5'), (6, 2, 'G5'), (8, 4, 'A5'), (12, 2, 'C6'), (14, 2, 'D6')],
    [(0, 4, 'D6'), (4, 2, 'B5'), (6, 2, 'G5'), (8, 6, 'D6'), (14, 2, 'B5')],
    [(0, 3, 'B5'), (3, 3, 'G5'), (6, 2, 'E5'), (8, 4, 'G5'), (12, 2, 'B5'), (14, 2, 'C6')],
    [(0, 4, 'C6'), (4, 2, 'A5'), (6, 2, 'E5'), (8, 8, 'A5')],
    [(0, 3, 'A5'), (3, 3, 'F5'), (6, 2, 'D5'), (8, 4, 'F5'), (12, 2, 'A5'), (14, 2, 'C6')],
    [(0, 4, 'B5'), (4, 2, 'D6'), (6, 2, 'B5'), (8, 4, 'G5'), (12, 2, 'A5'), (14, 2, 'B5')],
    [(0, 8, 'C6'), (8, 2, 'G5'), (10, 2, 'E5'), (12, 4, 'G5')],
    [(0, 12, 'C6')],
]
PRE_LEAD = [[(0, 16, 'C5')], [(0, 16, 'D5')], [(0, 16, 'E5')], [(0, 8, 'G5'), (8, 2, 'G5'), (10, 2, 'A5'), (12, 2, 'B5'), (14, 2, 'D6')]]
VERSE_FILL = [[], [], [], [(12, 2, 'E5'), (14, 2, 'G5')]]   # tiny fill at end of each 4-bar phrase

# vocal entries: (bar_offset, n_bars, display, tts_text, kind)
SECTIONS = {
    'intro': dict(chords=['F', 'Em', 'Dm', 'G'], drums=['none', 'none', 'basic', 'fill'], lead=HOOK[:4],
                  bells=[(0, 0), (1, 0)], vox=[(2, 2, '주문 들어왔습니다~', '주문 들어왔습니다', 'talk')], scene='title'),
    'hookintro': dict(chords=['F', 'G'], drums=['none', 'fill'], lead=[], bells=[(0, 0)],
                      vox=[(0, 2, '찾았다 내 사수님 (사수님!)', None, 'hook')], scene='title'),
    'verse1': dict(chords=['F', 'Em', 'Dm', 'G'] * 2, drums=['basic'] * 7 + ['fill'], lead=VERSE_FILL * 2, bells=[(0, 8), (4, 8)],
                   vox=[(0, 2, '새벽부터 띵동 띵동 주문은 쌓여가고', '새벽부터 띵동 띵동, 주문은 쌓여가고', 'line'),
                        (2, 2, '불판 위엔 식빵 여섯 장, 계란은 지글지글', '불판 위엔 식빵 여섯 장, 계란은 지글지글', 'line'),
                        (4, 2, '왼손은 빵을 집고 오른손은 소스를 짜', '왼손은 빵을 집고, 오른손은 소스를 짜', 'line'),
                        (6, 2, '섞이지 않는 두 손, 이건 무슨 게임인가', '섞이지 않는 두 손, 이건 무슨 게임인가', 'line')], scene='play'),
    'pre': dict(chords=['Dm', 'Em', 'F', 'G'], drums=['half', 'half', 'half', 'roll'], lead=PRE_LEAD, bells=[(3, 8)],
                vox=[(0, 1, '나는 알바 못 하겠다', '나는 알바 못 하겠다', 'line'),
                     (1, 1, '이 분 빠지면 두 명 뽑아야 돼', '이 분 빠지면 두 명 뽑아야 돼', 'line'),
                     (2, 1, '내일 저녁 메뉴는 정해졌다', '내일 저녁 메뉴는 정해졌다', 'line'),
                     (3, 1, '(띵동!)', None, 'sfx')], scene='build'),
    'chorus': dict(chords=['F', 'G', 'Em', 'Am', 'Dm', 'G', 'C', 'C7'], drums=['disco'] * 7 + ['fill'], lead=HOOK, bells=[],
                   vox=[(0, 2, '찾았다 내 사수님 (사수님!)', None, 'hook'),
                        (2, 2, '혼자서 3인분, 토스트 타이쿤', '혼자서 삼인분, 토스트 타이쿤', 'line'),
                        (4, 2, '왼손 오른손 쉬지 않는 손', '왼손, 오른손, 쉬지 않는 손', 'line'),
                        (6, 2, '찾았다 내 사수님 (사수님!)', None, 'hook')], scene='fever'),
    'verse2': dict(chords=['F', 'Em', 'Dm', 'G'] * 2, drums=['basic'] * 7 + ['fill'], lead=VERSE_FILL * 2, bells=[(0, 8)],
                   vox=[(0, 2, '세상이 평온하게 돌아가는 이유', '세상이 평온하게 돌아가는 이유', 'line'),
                        (2, 2, '차곡차곡 쌓여가는 누군가의 하루', '차곡차곡 쌓여가는 누군가의 하루', 'line'),
                        (4, 2, '4년 동안 구운 빵이 몇 장인지 몰라도', '사 년 동안 구운 빵이 몇 장인지 몰라도', 'line'),
                        (6, 2, '오늘도 묵묵히 "어, 다 해치워줄게"', '오늘도 묵묵히, 어, 다 해치워줄게', 'line')], scene='play'),
    'bridge': dict(chords=['Am', 'Em', 'F', 'G'], drums=['basic', 'basic', 'basic', 'roll'], lead=[], bells=[],
                   vox=[(0, 1, '연예인 광고? 필요 없어', '연예인 광고? 필요 없어', 'rap'),
                        (1, 1, '현장에서 뛰는 게 진짜', '현장에서 뛰는 게 진짜', 'rap'),
                        (2, 1, '천만 뷰 찍고 본사가 달려와', '천만 뷰 찍고 본사가 달려와', 'rap'),
                        (3, 1, '성실함이 결국 이기는 거야', '성실함이 결국 이기는 거야', 'rap')], scene='rap'),
    'outro': dict(chords=['F', 'G', 'C', 'C'], drums=['disco', 'disco', 'none', 'none'], lead=HOOK[:2] + [[(0, 12, 'C6')], []],
                  bells=[(2, 8)], vox=[(2, 2, '너무 바빠서... 카메라 끌게요', '너무 바빠서. 카메라 끌게요', 'talk')],
                  scene='outro', powerdown=(3, 8)),
}

ARR = {
    'main': ['intro', 'verse1', 'pre', 'chorus', 'verse2', 'bridge', 'chorus', 'chorus', 'outro'],
    'shorts': ['hookintro', 'chorus', 'pre', 'chorus', 'outro'],
}


# ---------------------------------------------------------------- render

def place(buf, x, t, gain=1.0):
    s = int(round(t * SR))
    if s >= len(buf): return
    e = min(len(buf), s + len(x))
    buf[s:e] += x[:e - s] * gain


def drums_bar(buf, t0, style, last_of_song=False):
    if style == 'none': return
    for st in range(16):
        t = t0 + st * STEP
        if style in ('basic', 'disco', 'fill', 'roll'):
            if st % 4 == 0 and not (style == 'roll' and st >= 8): place(buf, kick(), t, 0.9)
        if style == 'half' and st in (0, 10): place(buf, kick(), t, 0.85)
        if style in ('basic', 'disco') and st in (4, 12): place(buf, snare(), t, 0.55)
        if style == 'half' and st == 8: place(buf, snare(), t, 0.55)
        if style == 'fill' and (st in (4, 12) or st >= 13): place(buf, snare(), t, 0.5 if st < 13 else 0.4)
        if style == 'roll' and (st in (4,) or st >= 8): place(buf, snare(), t, 0.25 + 0.03 * (st - 8 if st >= 8 else 0))
        # hats
        if style == 'disco':
            if st % 4 == 2: place(buf, hat(True), t, 0.35)
            else: place(buf, hat(), t, 0.25)
        elif style in ('basic', 'fill', 'half') and st % 2 == 0 and st % 4 != 0:
            place(buf, hat(), t, 0.3)


def build(arr_name, out_prefix, cache):
    os.makedirs(cache, exist_ok=True)
    arr = ARR[arr_name]
    nbars = sum(len(SECTIONS[s]['chords']) for s in arr)
    total = nbars * BAR + 2.5
    n = int(total * SR)
    drums, bass, arp, lead, vox, sfx = (np.zeros(n) for _ in range(6))
    tl = dict(bpm=BPM, bar=BAR, duration=total, sections=[], captions=[], bells=[], hits=[], powerdown=None)

    bar_i = 0
    for si, name in enumerate(arr):
        S = SECTIONS[name]
        t_sec = bar_i * BAR
        tl['sections'].append(dict(name=name, scene=S['scene'], start=t_sec, end=t_sec + len(S['chords']) * BAR))
        for b, ch in enumerate(S['chords']):
            t0 = t_sec + b * BAR
            drums_bar(drums, t0, S['drums'][b])
            if S['drums'][b] == 'disco':
                tl['hits'] += [t0 + k * BEAT for k in range(4)]
            # bass: octave bounce on 8ths (triangle + soft pulse)
            root = midi(CHORDS[ch][0] + '2')
            if root > midi('E2'): root -= 12
            for e8 in range(8):
                if S['drums'][b] == 'none' and name != 'outro' and e8 % 4: continue
                m = root + (12 if e8 % 2 else 0)
                x = tri(hz(m), STEP * 2 * 0.92) * 0.9; x[:int(STEP * 2 * 0.9 * SR)] += pulse(hz(m), STEP * 2 * 0.9, 0.5, decay=0.08) * 0.12
                place(bass, x, t0 + e8 * STEP * 2)
            # arp: chord tones in 16ths, octave 5
            tones = [midi(c + '5') for c in CHORDS[ch]]
            for st in range(16):
                m = tones[st % 4] + (12 if (st // 4) % 2 and name in ('chorus', 'outro') else 0)
                place(arp, pulse(hz(m), STEP * 0.85, 0.125, decay=0.06), t0 + st * STEP)
            # lead
            if b < len(S['lead']):
                for st, ln, note in S['lead'][b]:
                    place(lead, pulse(hz(midi(note)), ln * STEP * 0.95, 0.25, vib=0.006, r=0.05), t0 + st * STEP)
        for bb, off in S['bells']:
            t = t_sec + bb * BAR + off * STEP
            place(sfx, bell(), t, 0.8); tl['bells'].append(t)
        if 'powerdown' in S:
            bb, off = S['powerdown']
            t = t_sec + bb * BAR + off * STEP
            place(sfx, powerdown(), t); tl['powerdown'] = t
        # vocals
        for bo, nb, disp, text, kind in S['vox']:
            ts = t_sec + bo * BAR
            slot = nb * BAR
            if kind == 'hook':
                parts = [('찾았다!', 0), ('내', 6), ('사수님!', 8)]
                for word, st in parts:
                    w = fx(tts_wav(word, cache), cache, tempo=1.25)
                    place(vox, w[:int(STEP * (6 if word != '내' else 2) * SR)] * env(min(len(w), int(STEP * (6 if word != '내' else 2) * SR)), r=0.03), ts + st * STEP, 1.0)
                # crowd echo on the next bar: low + high voice
                for p, g in ((0.82, 0.8), (1.18, 0.5)):
                    w = fx(tts_wav('사수님!', cache), cache, tempo=1.2, pitch=p)
                    place(vox, w, ts + BAR, g)
                tl['captions'].append(dict(start=ts, end=ts + slot, text=disp, kind=kind,
                                           words=[dict(t=ts + 0 * STEP, w='찾았다'), dict(t=ts + 6 * STEP, w='내'),
                                                  dict(t=ts + 8 * STEP, w='사수님'), dict(t=ts + BAR, w='(사수님!)')]))
                continue
            if kind == 'sfx':
                tl['captions'].append(dict(start=ts, end=ts + slot, text=disp, kind=kind, vstart=ts, vend=ts + slot * 0.5))
                continue
            raw = load_wav(tts_wav(text, cache))
            natural = len(raw) / SR
            lead_in = STEP * (1 if nb == 1 else 2)
            target = slot - lead_in - STEP * (1 if nb == 1 else 3)
            tempo = max(1.08 if kind != 'talk' else 1.0, natural / target)
            w = fx(tts_wav(text, cache), cache, tempo=tempo)
            place(vox, w, ts + lead_in, 1.0)
            tl['captions'].append(dict(start=ts, end=ts + slot, text=disp, kind=kind,
                                       vstart=ts + lead_in, vend=ts + lead_in + len(w) / SR, tempo=round(tempo, 3)))
        bar_i += len(S['chords'])

    # ---- mix
    vox_env = np.convolve(np.abs(vox), np.ones(2048) / 2048, mode='same')
    duck = 1 - 0.35 * np.clip(vox_env / (vox_env.max() + 1e-9) * 4, 0, 1)
    music = drums * 0.55 + bass * 0.42 + arp * 0.10 + lead * 0.16
    music *= duck
    # stereo: arp & lead delayed ~11ms on the right for width
    d = int(0.011 * SR)
    wide = (arp * 0.10 + lead * 0.16) * duck
    L = music + vox * 0.95 + sfx * 0.6
    R = music - wide + np.concatenate([np.zeros(d), wide[:-d]]) + vox * 0.95 + sfx * 0.6
    st = np.stack([L, R], 1)
    st = np.tanh(st * 1.3) / np.tanh(1.3)
    st /= np.abs(st).max() / 0.92
    pcm = (st * 32767).astype(np.int16)
    tmp = out_prefix + '.raw.wav'
    with wave.open(tmp, 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
    # soften square-wave aliasing
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', tmp, '-af', 'lowpass=f=11000', out_prefix + '.wav'], check=True)
    os.remove(tmp)
    with open(out_prefix + '.timeline.json', 'w') as f:
        json.dump(tl, f, ensure_ascii=False, indent=1)
    print(f'{arr_name}: {total:.1f}s, {nbars} bars, {len(tl["captions"])} captions')


if __name__ == '__main__':
    build(sys.argv[1], sys.argv[2], sys.argv[3])
