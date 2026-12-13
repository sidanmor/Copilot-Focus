"""Add synchronized Andrew narration without re-encoding the walkthrough visuals."""
import argparse
import asyncio
import json
from pathlib import Path
import re
import subprocess
import wave

import edge_tts
import imageio_ffmpeg


ROOT = Path(__file__).resolve().parents[1]
VOICE = "en-US-AndrewMultilingualNeural"
RATE = "+4%"
SAMPLE_RATE = 48000
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


def run(*arguments):
    return subprocess.run(
        [FFMPEG, "-hide_banner", *arguments],
        capture_output=True, check=True,
    )


def duration(path):
    result = subprocess.run(
        [FFMPEG, "-hide_banner", "-i", str(path)], capture_output=True, text=True,
    )
    match = re.search(r"Duration: (\d+):(\d+):([\d.]+)", result.stderr)
    if not match:
        raise RuntimeError(f"Cannot read media duration: {path}")
    hours, minutes, seconds = map(float, match.groups())
    return hours * 3600 + minutes * 60 + seconds


def video_hash(path):
    return run("-v", "error", "-i", str(path), "-map", "0:v:0",
               "-c", "copy", "-f", "hash", "-").stdout


def timestamp(seconds):
    milliseconds = round(seconds * 1000)
    hours, milliseconds = divmod(milliseconds, 3600000)
    minutes, milliseconds = divmod(milliseconds, 60000)
    seconds, milliseconds = divmod(milliseconds, 1000)
    return f"{hours:02}:{minutes:02}:{seconds:02}.{milliseconds:03}"


async def build(name, cues, work, source=None):
    source = source or ROOT / "docs" / "videos" / f"{name}-walkthrough.mp4"
    total = duration(source)
    track = bytearray(round(total * SAMPLE_RATE) * 2)
    subtitles, report = [], []
    for index, cue in enumerate(cues):
        audio = work / f"{name}-{index + 1}.mp3"
        for attempt in range(3):
            boundaries = []
            communication = edge_tts.Communicate(
                cue["text"], VOICE, rate=RATE, boundary="WordBoundary",
            )
            try:
                with audio.open("wb") as stream:
                    async for chunk in communication.stream():
                        if chunk["type"] == "audio":
                            stream.write(chunk["data"])
                        elif chunk["type"] == "WordBoundary":
                            boundaries.append((
                                chunk["offset"] / 10_000_000,
                                (chunk["offset"] + chunk["duration"]) / 10_000_000,
                                chunk["text"],
                            ))
                break
            except edge_tts.exceptions.ConnectionClosedBeforeAudio:
                if attempt == 2:
                    raise
                print(f"{name} cue {index + 1}: speech service closed before audio; retrying exact voice.", flush=True)
                await asyncio.sleep(2 * (attempt + 1))
        pcm = run("-v", "error", "-i", str(audio),
                  "-f", "s16le", "-ac", "1", "-ar", str(SAMPLE_RATE), "-").stdout
        seconds = len(pcm) / (SAMPLE_RATE * 2)
        limit = cues[index + 1]["start"] - 0.2 if index + 1 < len(cues) else total - 0.4
        if not pcm or not boundaries or cue["start"] + seconds > limit:
            raise RuntimeError(
                f"{name} cue {index + 1} cannot fit without truncation: "
                f"{seconds:.2f}s available {limit - cue['start']:.2f}s"
            )
        if boundaries[-1][1] > seconds + 0.1:
            raise RuntimeError(f"Speech boundary exceeds decoded audio: {name} cue {index + 1}")
        offset = round(cue["start"] * SAMPLE_RATE) * 2
        track[offset:offset + len(pcm)] = pcm
        subtitles.append(
            f"{timestamp(cue['start'] + boundaries[0][0])} --> "
            f"{timestamp(cue['start'] + min(boundaries[-1][1], seconds))}\n{cue['text']}\n"
        )
        report.append({"start": cue["start"], "end": round(cue["start"] + seconds, 3),
                       "next_boundary": limit, "text": cue["text"]})
        print(f"{name} cue {index + 1}: {seconds:.2f}s, fits with no truncation", flush=True)

    wave_path = work / f"{name}-narration.wav"
    with wave.open(str(wave_path), "wb") as stream:
        stream.setnchannels(1)
        stream.setsampwidth(2)
        stream.setframerate(SAMPLE_RATE)
        stream.writeframes(track)
    measurement = run(
        "-i", str(wave_path), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
        "-f", "null", "-",
    ).stderr.decode()
    measured, _ = json.JSONDecoder().raw_decode(measurement[measurement.rindex("{"):])
    normalization = (
        "loudnorm=I=-16:TP=-1.5:LRA=11:linear=true:"
        f"measured_I={measured['input_i']}:measured_TP={measured['input_tp']}:"
        f"measured_LRA={measured['input_lra']}:measured_thresh={measured['input_thresh']}:"
        f"offset={measured['target_offset']}"
    )
    output = work / f"{name}-walkthrough.mp4"
    run("-v", "error", "-y", "-i", str(source), "-i", str(wave_path),
        "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy",
        "-af", normalization, "-c:a", "aac", "-b:a", "128k",
        "-ac", "1", "-ar", str(SAMPLE_RATE), "-t", str(total),
        "-movflags", "+faststart", str(output))
    run("-v", "error", "-xerror", "-i", str(output), "-f", "null", "-")
    if video_hash(source) != video_hash(output):
        raise RuntimeError(f"Visual stream changed: {name}")
    (work / f"{name}-walkthrough.en.vtt").write_text(
        "WEBVTT\n\n" + "\n".join(subtitles), encoding="utf-8",
    )
    (work / f"{name}-timing-report.json").write_text(
        json.dumps({"voice": VOICE, "rate": RATE, "duration": total, "cues": report}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"{name}: {total:.2f}s, unchanged video stream, {VOICE}", flush=True)


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-dir", type=Path, required=True,
                        help="External directory for audio, outputs and timing evidence.")
    parser.add_argument("--video", choices=["focus", "next-prompts"],
                        help="Rebuild only one walkthrough.")
    parser.add_argument("--source-video", type=Path,
                        help="Replacement visual recording; requires --video.")
    args = parser.parse_args()
    work = args.work_dir.resolve()
    if work == ROOT or ROOT in work.parents:
        raise ValueError("Keep the media-build directory outside the repository.")
    work.mkdir(parents=True, exist_ok=True)
    voices = await edge_tts.list_voices()
    if not any(item["ShortName"] == VOICE for item in voices):
        raise RuntimeError(f"Required voice unavailable: {VOICE}; no substitution allowed.")
    manifest = json.loads((ROOT / "docs" / "videos" / "narration.json").read_text(encoding="utf-8"))
    if manifest["voice"] != VOICE or manifest["rate"] != RATE:
        raise ValueError("The manifest must match the exact required voice and rate.")
    if args.source_video and not args.video:
        raise ValueError("--source-video requires --video.")
    for name, cues in manifest["videos"].items():
        if not args.video or name == args.video:
            await build(name, cues, work, args.source_video)


if __name__ == "__main__":
    asyncio.run(main())
