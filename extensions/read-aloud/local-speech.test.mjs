import test from "node:test";
import assert from "node:assert/strict";
import { localSpeech } from "./local-speech.mjs";

test("Windows speech word marks match the synthesized waveform", {
    skip: !localSpeech && "Requires Windows system speech",
}, async t => {
    const voices = await localSpeech.voices();
    const desktopVoices = voices.filter(voice =>
        voice.engine === "windows-sapi" && /^Microsoft (David|Zira) Desktop$/.test(voice.name));
    if (!desktopVoices.length) return t.skip("Requires a standard Windows English desktop voice");
    for (const voice of desktopVoices) {
        const { audio, marks } = await localSpeech.render(voice.id, "One. Two. Three. Four.");
        const wav = Buffer.from(audio, "base64");
        assert.equal(wav.toString("ascii", 8, 12), "WAVE");
        const bytesPerSecond = wav.readUInt32LE(28);
        const data = wav.indexOf("data", 36, "ascii") + 8;
        const window = bytesPerSecond / 50;
        const onsets = [];
        let lastAudible = -1;
        // The periods leave enough silence to find each word onset in the PCM.
        for (let from = data; from + window <= wav.length; from += window) {
            let peak = 0;
            for (let at = from; at < from + window; at += 2) {
                peak = Math.max(peak, Math.abs(wav.readInt16LE(at)));
            }
            if (peak <= 150) continue;
            const time = (from - data) / bytesPerSecond;
            if (time - lastAudible > 0.15) onsets.push(time);
            lastAudible = time;
        }
        assert.deepEqual(marks.map(([offset]) => offset), [0, 5, 10, 17], voice.name);
        assert.equal(onsets.length, marks.length, voice.name);
        for (let index = 0; index < marks.length; index++) {
            assert.ok(Math.abs(marks[index][1] - onsets[index]) < 0.1,
                `${voice.name}: word ${index + 1} marked at ${marks[index][1]}s, waveform at ${onsets[index]}s`);
        }
    }
});

test("Windows modern voices are listed and can render seekable local audio", {
    skip: !localSpeech && "Requires Windows system speech",
}, async t => {
    const voices = await localSpeech.voices();
    const voice = voices.find(item => item.engine === "windows-modern");
    if (!voice) return t.skip("Requires an installed Windows modern speech voice");

    const { audio, marks } = await localSpeech.render(voice.id, "One. Two. Three. Four.");
    const wav = Buffer.from(audio, "base64");
    assert.equal(wav.toString("ascii", 8, 12), "WAVE");
    assert.deepEqual(marks, []);
});
