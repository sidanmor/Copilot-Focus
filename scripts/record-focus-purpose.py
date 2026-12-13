"""Record the current Focus renderer with isolated synthetic calendar and sessions."""
import argparse
import json
from pathlib import Path
import subprocess
import time

import imageio_ffmpeg
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-dir", required=True, type=Path)
    args = parser.parse_args()
    work = args.work_dir.resolve()
    if work == ROOT or ROOT in work.parents:
        raise ValueError("Keep recording outputs outside the repository.")
    work.mkdir(parents=True, exist_ok=True)
    server = subprocess.Popen(
        ["node", str(ROOT / "scripts" / "focus-video-fixture.mjs")],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        line = server.stdout.readline()
        if not line:
            raise RuntimeError(server.stderr.read())
        url = json.loads(line)["url"]
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True, channel="msedge")
            try:
                context = browser.new_context(
                    viewport={"width": 1600, "height": 1000}, color_scheme="light",
                    reduced_motion="reduce", record_video_dir=str(work),
                    record_video_size={"width": 1600, "height": 1000},
                )
                page = context.new_page()
                started = time.monotonic()
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(url, wait_until="networkidle")
                frame = page.frame_locator("#canvas")
                frame.locator("#recommended-name").filter(has_text="API cache plan").wait_for()
                frame.locator("html").evaluate("e => e.style.zoom='1.15'")
                video = page.video

                def until(seconds):
                    page.wait_for_timeout(max(0, seconds - (time.monotonic() - started)) * 1000)

                def scene(number, caption, detail):
                    page.evaluate("([n,c,d]) => {document.querySelector('#step').textContent=n;document.querySelector('#caption').textContent=c;document.querySelector('#detail').textContent=d}", [str(number), caption, detail])

                def point(locator):
                    locator.scroll_into_view_if_needed()
                    bounds = locator.bounding_box()
                    page.mouse.move(bounds["x"] + bounds["width"] / 2, bounds["y"] + bounds["height"] / 2, steps=12)

                scene(1, "Focus helps choose which agent session needs your attention next.",
                      "Real current renderer. Synthetic sessions and calendar; no live actions.")
                until(3)
                page.screenshot(path=str(work / "focus-purpose-preview.png"))
                until(6.5)
                scene(2, "Optional calendar: consider time before the next meeting or workday's end.",
                      "Without calendar access, Focus still ranks work without inventing a time window.")
                point(frame.locator("#calendar-label"))
                until(13.3)
                scene(3, "Estimate time to read the agent's answer and respond.",
                      "Estimated demand, not measured personal reading speed. Reading uses a 220-word/minute baseline.")
                frame.get_by_text("Why this session", exact=True).click()
                point(frame.locator("#costs"))
                page.screenshot(path=str(work / "focus-purpose-estimates.png"))
                until(20.7)
                scene(4, "Attention, priority and context switching help select a best-fit session.",
                      "The rationale explains the recommendation. Estimates guide selection; you stay in control.")
                point(frame.locator("#reason"))
                until(28.7)
                scene(5, "Tailor selection in Focus Settings: included sessions and ranking guidance.",
                      "Soft preferences shape ranking; exclusions and approval safeguards remain authoritative.")
                frame.locator("#settings-summary").click()
                frame.locator("#selection-guidance").fill("Prefer finishing the current project. Before meetings, favor quick decisions.")
                point(frame.locator("#selection-guidance"))
                page.screenshot(path=str(work / "focus-purpose-settings.png"))
                until(39.2)
                assert not errors, errors
                context.close()
                output = work / "focus-purpose-silent.mp4"
                subprocess.run([
                    imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-y",
                    "-i", str(video.path()), "-an", "-t", "39.2", "-c:v", "libx264",
                    "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
                    "-movflags", "+faststart", str(output),
                ], check=True)
                print(output)
            finally:
                browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)


if __name__ == "__main__":
    main()
