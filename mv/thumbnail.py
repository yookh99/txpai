"""1280x720 pixel-art thumbnail. usage: python thumbnail.py TIMELINE_PREFIX FONT_DIR OUT.png"""
import sys, json
sys.path.insert(0, __import__('os').path.dirname(__file__))
from video import R, P
from PIL import Image, ImageDraw

prefix, fonts, out = sys.argv[1:4]
tl = json.load(open(prefix + '.timeline.json'))
r = R('main', tl, fonts)
r.L = dict(hud=0, rail=(14, 36), grid=(150, 96, 300, 160), cap=(0, 0, 0, 0), shake=0)
im = Image.new('RGB', (320, 180)); d = ImageDraw.Draw(im); d.fontmode = '1'
t = 33.2
r.background(d, t, 'fever', 0)
r.griddle(d, t, 8, 'fever', 2.0)
r.hands(d, t, 8, 'fever', 2.0)
# logo
d.rectangle([0, 0, 320, 13], fill=P['ink'])
r.text(d, (4, 1), 'TOAST TYCOON', r.f11b, 'yellow', outline=None)
r.rec(d, 0.1, (276, 2))
# headline
r.text(d, (10, 22), '찾았다', r.f33, 'yellow')
r.text(d, (10, 56), '내 사수님', r.f33, 'white')
# badges
d.rectangle([10, 98, 132, 116], fill=P['red'], outline=P['ink'])
r.text(d, (71, 101), '1300만뷰 그 알바생', r.f11b, 'white', outline=None, anchor='ma')
d.rectangle([10, 120, 132, 138], fill=P['yellow'], outline=P['ink'])
r.text(d, (71, 123), '♪ 헌정 응원송', r.f11b, 'ink', outline=None, anchor='ma')
r.text(d, (300, 166), 'COMBO x10,000,000', r.f11b, 'yellow', anchor='ra')
r.text(d, (226, 80), 'PERFECT!', r.f11b, 'green')
r.text(d, (162, 80), '+3인분', r.f11b, 'pink')
im.resize((1280, 720), Image.NEAREST).save(out)
print('wrote', out)
