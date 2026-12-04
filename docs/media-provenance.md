# Product media

- The D1 shell at `apps/web/public/assets/pager/d1.png` is derived from
  the approved transparent SIGNAL-99 D1 art. The
  [D1 build script](../scripts/build-pager-d1.py) pins the source PNG's
  SHA-256 and adds the exposed charm outline. The Crew icon is derived
  from the same D1 design.
- Dead-Line Dan's pixel-art sprite sheets belong to the SIGNAL-99
  product. The [V3 asset notes](../apps/web/public/assets/v3/README.md)
  describe frame registration and identify the ImageGen-derived motion
  poses. `motion.json` defines sprite positions and timing.
- The Showcase synthesizes its pager tones in Web Audio. The Crew
  build generates PCM WAVs from the shared tone patterns.
