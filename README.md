# Pumpkin Visualizer

A live-audio music visualizer that runs as a desktop app (Electron). It listens to an audio input,
such as BlackHole carrying your Mac's output or the output of rekordbox or Serato. It finds the beat and tempo and
drives six visualizers, including MilkDrop presets and a 3D head-banging pumpkin guy.

Everything runs locally. The 3D and MilkDrop libraries are bundled in `renderer/vendor/`, so it works offline.

## Run it

Needs [Node.js](https://nodejs.org) 18+.

```bash
npm install
npm start
```

The first launch asks for microphone access. Allow it: that's how the app reads the audio input.

## Getting your music into it

1. Install BlackHole 2ch (`brew install blackhole-2ch`).
2. In **Audio MIDI Setup**, create a **Multi-Output Device** with your speakers or DJ controller (primary) and BlackHole (drift correction on).
3. Set that Multi-Output Device as your Mac's sound output.
4. In the app, click **Scan devices**, pick **BlackHole 2ch**, then click **Start**.

## Keys

| Key | |
|---|---|
| 1–6 | Visualizers: beat dot · spectrum · pumpkin painter · head-banger · MilkDrop · MilkDrop + floating guy |
| B / T | Control board |
| N / P | Next / previous MilkDrop preset |
| ↑ / ↓ | Beat sensitivity |
| F | Fullscreen |
| H | Level HUD |
| C | Clear the painter canvas |
| Esc | Back to audio setup |

## Control board

Press **B**. The board opens on the left and the visualizer keeps running on the right, so you see each change live.

- **Beat engine:** the kick filter cutoff, kick threshold rules, gate, minimum kick gap, tempo range, how much
  evidence it needs before switching tempo, phase pull, and the visual beat offset.
- **Bands:** six editable frequency bands. Each band has a low and high cutoff, gain, attack, release, floor, curve, and a
  relative or absolute mode, plus a live meter.
- **Mapping:** a grid that sets how much each band drives each of the guy's movements: nod, bob, body bang, tilt,
  sway, arms, energy, float speed, tumble, size pulse and glow.

Settings save automatically to `settings.json` in the app's data folder
(`~/Library/Application Support/pumpkin-visualizer/` on macOS). **Copy JSON** and **Paste JSON** move settings around.

## How the beat tracking works

- **Audio thread:** an AudioWorklet looks at every sample, in 10 ms frames. It finds kicks as sudden rises in the
  low-passed low end, measured against an adaptive threshold.
- **Tempo:** it autocorrelates the last 6 s of onset strength every 0.5 s (65–190 BPM). A new tempo only takes over
  after several agreeing readings that also match the spacing of the kicks.
- **Beat clock:** a steady clock runs at that tempo. Kicks that land near a clock beat nudge its phase. When the kick
  drops out, as in a breakdown, it keeps ticking at the last tempo, so the BPM holds until a new one is found.

## Licenses

three.js and butterchurn (MIT) are bundled in `renderer/vendor/` with their license files.
