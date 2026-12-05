# 찾았다 내 사수님 (TOAST TYCOON): 뮤직비디오 제작물

- `output/`: 완성 영상(본편 16:9, 쇼츠 9:16)과 썸네일
- `업로드_패키지.md`: 제목, 설명란, 해시태그, 고정 댓글
- `CHATGPT_가이드.md`: ChatGPT와 Suno로 같은 영상을 만드는 복사-붙여넣기 지시문

## 다시 만들기
필요한 것: python3 (numpy, Pillow, gTTS), ffmpeg, 폰트 Galmuri11 (Regular/Bold, OFL)
```bash
python mv/music.py main  build/main   build/cache     # 칩튠 반주 + TTS 보컬 + timeline.json
python mv/music.py shorts build/shorts build/cache
python mv/video.py main   build/main   FONT_DIR mv/output/sasunim_main_16x9.mp4
python mv/video.py shorts build/shorts FONT_DIR mv/output/sasunim_shorts_9x16.mp4
python mv/thumbnail.py build/main FONT_DIR mv/output/thumbnail.png
```
가사, 구성, 박자는 `music.py`의 `SECTIONS`와 `ARR`에서 수정합니다.
