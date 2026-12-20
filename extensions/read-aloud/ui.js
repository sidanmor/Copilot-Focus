import { skipTime, wordIndexAtOffset, wordIndexAtTime, wordRanges } from "./answer.mjs";
import { renderConversation } from "./conversation.js";

const token = new URLSearchParams(location.search).get("token");
const status = document.querySelector("#status");
const answerPanel = document.querySelector("#answer");
const playButton = document.querySelector("#play");
const stopButton = document.querySelector("#stop");
const backButton = document.querySelector("#back");
const forwardButton = document.querySelector("#forward");
const voiceSelect = document.querySelector("#voice");
const includeOnlineVoices = document.querySelector("#include-online-voices");
const speed = document.querySelector("#speed");
const position = document.querySelector("#position");
const positionValue = document.querySelector("#position-value");
const newAnswerNotice = document.querySelector("#new-answer");
const useLatestButton = document.querySelector("#use-latest");
const settingsMenu = document.querySelector(".settings-menu");
const openSettingsButton = document.querySelector("#open-settings");
const settingsDialog = document.querySelector("#settings-dialog");
const settingsForm = document.querySelector("#settings-form");
const settingsVoice = document.querySelector("#settings-voice");
const settingsSpeed = document.querySelector("#settings-speed");
const openAutomatically = document.querySelector("#open-automatically");
const settingsError = document.querySelector("#settings-error");
const resetSettingsButton = document.querySelector("#reset-settings");
const cancelSettingsButton = document.querySelector("#cancel-settings");
const saveSettingsButton = document.querySelector("#save-settings");
const speech = window.speechSynthesis;
const audio = new Audio();

let windowsVoices = [];
let audioUrl;
let audioRequest;
let markerFrame;
let marks = [];
let currentAnswer;
let spokenText = "";
let pendingAnswer;
let ranges = [];
let wordElements = [];
let currentWord = -1;
let voices = [];
let selectedVoice;
let savedSettings;
let settingsDraft;
let voiceManuallyChanged = false;
let revision = -1;
let isPlaying = false;
let playbackGeneration = 0;

function updateControls() {
    const supported = speech && typeof SpeechSynthesisUtterance === "function";
    const canRead = (windowsVoices.length || supported) && currentAnswer && ranges.length && voices.length;
    playButton.disabled = !canRead;
    const playLabel = isPlaying ? "Restart here" : "Read aloud";
    playButton.setAttribute("aria-label", playLabel);
    playButton.title = playLabel;
    stopButton.disabled = !isPlaying;
    voiceSelect.disabled = !voices.length;
    position.disabled = !ranges.length;
    const seekable = Number.isFinite(audio.duration) && audio.duration > 0;
    backButton.disabled = !seekable || audio.currentTime === 0;
    forwardButton.disabled = !seekable || audio.currentTime >= audio.duration;
}

function showStatus() {
    if (!windowsVoices.length && (!speech || typeof SpeechSynthesisUtterance !== "function")) {
        status.textContent = "Speech synthesis is not available in this canvas browser.";
    } else if (!voices.length) {
        status.textContent = "No local speech voices are available on this device.";
    } else if (!currentAnswer) {
        status.textContent = "No assistant reply is available yet.";
    } else if (savedSettings && !findPreferredVoice(savedSettings)) {
        status.textContent = `Saved voice ${savedSettings.voiceName} (${savedSettings.voiceLang}) is unavailable. Using ${selectedVoice?.name || "an available voice"}.`;
    } else if (!isPlaying) {
        status.textContent = "Ready. Choose a voice and press Read aloud.";
    }
}

function setActiveWord(index, scroll = false) {
    if (!ranges.length) return;
    const bounded = Math.max(-1, Math.min(index, ranges.length - 1));
    if (wordElements[currentWord]) wordElements[currentWord].classList.remove("active");
    currentWord = bounded;
    wordElements[currentWord]?.classList.add("active");
    position.value = String(Math.max(0, currentWord));
    positionValue.value = `${currentWord + 1} / ${ranges.length}`;
    if (scroll) wordElements[currentWord]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderAnswer(answer) {
    stopPlayback();
    clearAudio();
    currentAnswer = answer;
    pendingAnswer = undefined;
    currentWord = -1;
    spokenText = "";
    ranges = [];
    wordElements = [];
    newAnswerNotice.hidden = true;

    const fragment = document.createDocumentFragment();
    for (const message of answer.messages) {
        const section = document.createElement("section");
        section.className = "answer-message";
        renderConversation(section, message.text);
        markupWords(section);
        fragment.append(section);
    }
    answerPanel.replaceChildren(fragment);
    position.max = String(Math.max(0, ranges.length - 1));
    position.value = "0";
    positionValue.value = ranges.length ? `1 / ${ranges.length}` : "0 / 0";
    updateControls();
    showStatus();
}

function markupWords(element) {
    for (const child of [...element.childNodes]) {
        if (child.nodeType === Node.ELEMENT_NODE) {
            if (child.matches(".code-heading")) continue;
            markupWords(child);
            if (child.matches("p, li, pre, blockquote, h1, h2, h3, h4, tr")) spokenText += "\n";
            else if (child.matches("th, td")) spokenText += " ";
            continue;
        }
        if (child.nodeType !== Node.TEXT_NODE) continue;
        const text = child.data;
        const words = document.createDocumentFragment();
        let offset = 0;
        for (const { start, end } of wordRanges(text)) {
            words.append(text.slice(offset, start));
            const word = document.createElement("span");
            word.className = "word";
            word.dataset.wordIndex = String(ranges.length);
            word.textContent = text.slice(start, end);
            words.append(word);
            ranges.push({ start: spokenText.length + start, end: spokenText.length + end });
            wordElements.push(word);
            offset = end;
        }
        words.append(text.slice(offset));
        child.replaceWith(words);
        spokenText += text;
    }
}

function receiveState(state) {
    if (!state || !Number.isInteger(state.revision) || state.revision <= revision) return;
    revision = state.revision;
    if (!state.answer) {
        if (!currentAnswer) showStatus();
        return;
    }
    if (isPlaying) {
        pendingAnswer = state.answer;
        newAnswerNotice.hidden = false;
        return;
    }
    renderAnswer(state.answer);
}

function refreshVoices() {
    const previousVoice = selectedVoice?.id;
    const browserVoices = speech?.getVoices() || [];
    const installedNames = new Set(windowsVoices.map(voice => `${voice.name}\0${voice.lang}`));
    const browserOptions = browserVoices
        .filter(voice => voice.localService === true ||
            (includeOnlineVoices.checked && voice.localService === false))
        .filter(voice => voice.localService !== true ||
            !installedNames.has(`${voice.name}\0${voice.lang}`))
        .map(voice => ({
            id: `browser:${voice.voiceURI}`,
            name: voice.name,
            lang: voice.lang,
            engine: voice.localService === false ? "browser-online" : "browser-local",
            browserVoice: voice,
        }));
    voices = [...windowsVoices, ...browserOptions];
    voiceSelect.replaceChildren();
    voices.forEach((voice, index) => {
        const option = document.createElement("option");
        option.value = voice.id;
        const type = voice.engine === "windows-modern" ? " — Windows" :
            voice.engine === "browser-online" ? " — online" : "";
        option.textContent = `${voice.name} (${voice.lang})${type}`;
        voiceSelect.append(option);
    });
    selectedVoice = (voiceManuallyChanged && voices.find(voice => voice.id === previousVoice)) ||
        findPreferredVoice(savedSettings) ||
        voices.find(voice => voice.engine === "windows-sapi" || voice.engine === "windows-modern") ||
        voices[0];
    if (selectedVoice) voiceSelect.value = selectedVoice.id;
    renderSettingsVoices();
    updateControls();
    if (!isPlaying) showStatus();
}

function findPreferredVoice(preferences) {
    if (!preferences) return undefined;
    return voices.find(voice => preferences.voiceId && voice.id === preferences.voiceId) ||
        voices.find(voice => voice.name === preferences.voiceName && voice.lang === preferences.voiceLang);
}

function renderSettingsVoices(preferences = settingsDraft || savedSettings) {
    if (!settingsVoice || !preferences) return;
    settingsVoice.replaceChildren();
    const preferred = findPreferredVoice(preferences);
    if (!preferred) {
        const unavailable = document.createElement("option");
        unavailable.value = "__saved";
        unavailable.textContent = `${preferences.voiceName} (${preferences.voiceLang}) - unavailable on this device`;
        settingsVoice.append(unavailable);
    }
    for (const voice of voices) {
        const option = document.createElement("option");
        option.value = voice.id;
        option.textContent = `${voice.name} (${voice.lang})`;
        settingsVoice.append(option);
    }
    settingsVoice.value = preferred?.id || "__saved";
}

function openSettings() {
    if (!savedSettings) return;
    settingsMenu.open = false;
    settingsError.hidden = true;
    settingsError.textContent = "";
    settingsDraft = { ...savedSettings };
    renderSettingsVoices(settingsDraft);
    settingsVoice.value = findPreferredVoice(settingsDraft)?.id || "__saved";
    settingsSpeed.value = String(settingsDraft.speed);
    openAutomatically.checked = settingsDraft.openAutomatically;
    settingsDialog.showModal();
}

function defaultSettingsDraft() {
    return {
        revision: savedSettings.revision,
        voiceId: "",
        voiceName: "Microsoft Mark - English (United States)",
        voiceLang: "en-US",
        speed: 1,
        openAutomatically: false,
    };
}

openSettingsButton.addEventListener("click", openSettings);
document.addEventListener("click", event => {
    if (!settingsMenu.contains(event.target)) settingsMenu.open = false;
});
cancelSettingsButton.addEventListener("click", () => settingsDialog.close());
resetSettingsButton.addEventListener("click", () => {
    settingsDraft = defaultSettingsDraft();
    renderSettingsVoices(settingsDraft);
    settingsVoice.value = findPreferredVoice(settingsDraft)?.id || "__saved";
    settingsSpeed.value = String(settingsDraft.speed);
    openAutomatically.checked = settingsDraft.openAutomatically;
    settingsError.hidden = true;
});
settingsForm.addEventListener("submit", async event => {
    event.preventDefault();
    settingsError.hidden = true;
    saveSettingsButton.disabled = true;
    try {
        const selected = voices.find(voice => voice.id === settingsVoice.value);
        const voice = selected ? {
            voiceId: selected.id, voiceName: selected.name, voiceLang: selected.lang,
        } : {
            voiceId: settingsDraft.voiceId, voiceName: settingsDraft.voiceName, voiceLang: settingsDraft.voiceLang,
        };
        const response = await fetch("/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-read-aloud-token": token },
            body: JSON.stringify({
                ...settingsDraft,
                ...voice,
                speed: Number(settingsSpeed.value),
                openAutomatically: openAutomatically.checked,
            }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `Could not save settings (${response.status}).`);
        savedSettings = result;
        settingsDraft = { ...savedSettings };
        voiceManuallyChanged = false;
        speed.value = String(savedSettings.speed);
        refreshVoices();
        settingsDialog.close();
    } catch (error) {
        settingsError.textContent = error.message;
        settingsError.hidden = false;
    } finally {
        saveSettingsButton.disabled = false;
    }
});

function playFrom(index) {
    if (selectedVoice?.engine.startsWith("windows-")) {
        void playLocal(index);
        return;
    }
    if (!currentAnswer || !ranges.length || !voices.length || !speech) return;
    playbackGeneration++;
    const generation = playbackGeneration;
    speech.cancel();
    setActiveWord(index, true);
    const start = ranges[currentWord].start;
    const utterance = new SpeechSynthesisUtterance(spokenText.slice(start));
    utterance.voice = selectedVoice.browserVoice;
    utterance.rate = Number(speed.value);
    isPlaying = true;
    updateControls();
    status.textContent = "Reading aloud.";
    utterance.onboundary = event => {
        if (generation !== playbackGeneration || event.name !== "word" || !Number.isFinite(event.charIndex)) return;
        const next = wordIndexAtOffset(ranges, start + event.charIndex);
        if (next >= 0) setActiveWord(next, true);
    };
    utterance.onend = () => {
        if (generation !== playbackGeneration) return;
        finishPlayback();
    };
    utterance.onerror = event => {
        if (generation !== playbackGeneration) return;
        isPlaying = false;
        updateControls();
        status.textContent = `Speech stopped: ${event.error || "voice error"}.`;
    };
    speech.speak(utterance);
}

function stopPlayback() {
    playbackGeneration++;
    audioRequest?.abort();
    audioRequest = undefined;
    const wasPlaying = isPlaying;
    isPlaying = false;
    if (audioUrl) {
        audio.pause();
        stopMarkerFrames();
        syncAudioPosition();
    } else if (wasPlaying) speech?.cancel();
    updateControls();
}

function clearAudio() {
    audio.removeAttribute("src");
    if (audioUrl) {
        audio.load();
        URL.revokeObjectURL(audioUrl);
        audioUrl = undefined;
    }
    marks = [];
    updateControls();
}

function syncAudioPosition() {
    if (!audioUrl) return;
    const word = wordIndexAtTime(marks, audio.currentTime);
    if (word !== currentWord) setActiveWord(word, isPlaying);
}

function stopMarkerFrames() {
    if (markerFrame !== undefined) cancelAnimationFrame(markerFrame);
    markerFrame = undefined;
}

function updateMarkerFrame() {
    markerFrame = undefined;
    if (!audioUrl || audio.paused || audio.ended) return;
    syncAudioPosition();
    markerFrame = requestAnimationFrame(updateMarkerFrame);
}

function seekAudio(time) {
    audio.currentTime = time;
    syncAudioPosition();
    updateControls();
}

function seekToWord(index) {
    if (!audioUrl) return;
    seekAudio(index <= 0 ? 0 :
        (marks.find(mark => mark.word >= index) ?? marks.at(-1))?.time ?? 0);
}

async function playLocal(index) {
    if (!currentAnswer || !ranges.length || !selectedVoice?.engine.startsWith("windows-")) return;
    if (!audioUrl) index ??= currentWord;
    stopPlayback();
    const generation = playbackGeneration;
    isPlaying = true;
    updateControls();
    try {
        if (!audioUrl) {
            const controller = new AbortController();
            audioRequest = controller;
            status.textContent = "Preparing local audio...";
            const response = await fetch("/api/audio", {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-read-aloud-token": token },
                body: JSON.stringify({ voice: selectedVoice.id, text: spokenText }),
                signal: controller.signal,
            });
            const rendered = await response.json();
            if (generation !== playbackGeneration) return;
            if (!response.ok) throw new Error(rendered.error);
            audioRequest = undefined;
            marks = rendered.marks.map(([offset, time]) => ({ word: wordIndexAtOffset(ranges, offset), time }))
                .filter(mark => mark.word >= 0);
            const bytes = Uint8Array.from(atob(rendered.audio), char => char.charCodeAt(0));
            audioUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
            audio.src = audioUrl;
        }
        if (index !== undefined) seekToWord(index);
        else if (audio.ended) seekAudio(0);
        audio.playbackRate = Number(speed.value);
        await audio.play();
        if (generation === playbackGeneration) status.textContent = "Reading aloud.";
    } catch (error) {
        if (generation !== playbackGeneration) return;
        stopPlayback();
        status.textContent = `Speech stopped: ${error.message}`;
    }
}

for (const [button, delta] of [[backButton, -10], [forwardButton, 10]]) {
    button.addEventListener("click", () => {
        if (!Number.isFinite(audio.duration)) return;
        seekAudio(skipTime(audio.currentTime, audio.duration, delta));
    });
}
audio.addEventListener("loadedmetadata", () => {
    if (selectedVoice?.engine === "windows-modern" && !marks.length && Number.isFinite(audio.duration)) {
        marks = ranges.map(({ start }, word) => ({
            word,
            time: audio.duration * start / Math.max(1, spokenText.length),
        }));
        syncAudioPosition();
    }
    updateControls();
});
audio.addEventListener("playing", () => {
    stopMarkerFrames();
    updateMarkerFrame();
});
audio.addEventListener("pause", stopMarkerFrames);
audio.addEventListener("waiting", stopMarkerFrames);
for (const event of ["seeked", "timeupdate"]) {
    audio.addEventListener(event, () => {
        syncAudioPosition();
        updateControls();
    });
}
audio.addEventListener("ended", () => {
    stopPlayback();
    finishPlayback();
});
function finishPlayback() {
    isPlaying = false;
    const previous = currentAnswer?.messages;
    const next = pendingAnswer?.messages;
    if (previous && next?.length > previous.length &&
        previous.every(({ id, text }, index) => id === next[index].id && text === next[index].text)) {
        const resumeWord = ranges.length;
        renderAnswer(pendingAnswer);
        if (resumeWord < ranges.length) playFrom(resumeWord);
        return;
    }
    updateControls();
    showStatus();
}
playButton.addEventListener("click", () => {
    if (selectedVoice?.engine.startsWith("windows-")) void playLocal(isPlaying ? currentWord : undefined);
    else playFrom(Math.max(0, currentWord));
});
stopButton.addEventListener("click", () => {
    stopPlayback();
    showStatus();
});
voiceSelect.addEventListener("change", () => {
    const wasPlaying = isPlaying;
    const word = currentWord;
    stopPlayback();
    clearAudio();
    selectedVoice = voices.find(voice => voice.id === voiceSelect.value);
    voiceManuallyChanged = true;
    if (wasPlaying) playFrom(Math.max(0, word));
});
includeOnlineVoices.addEventListener("change", () => {
    if (!includeOnlineVoices.checked && selectedVoice?.engine === "browser-online") {
        stopPlayback();
        clearAudio();
    }
    refreshVoices();
});
speed.addEventListener("change", () => {
    if (selectedVoice?.engine.startsWith("windows-")) audio.playbackRate = Number(speed.value);
    else if (isPlaying) playFrom(currentWord);
});
position.addEventListener("input", () => {
    setActiveWord(Number(position.value));
    if (selectedVoice?.engine.startsWith("windows-")) seekToWord(currentWord);
});
position.addEventListener("change", () => {
    if (!selectedVoice?.engine.startsWith("windows-") && isPlaying) playFrom(currentWord);
});
answerPanel.addEventListener("click", event => {
    const word = event.target.closest("[data-word-index]");
    if (word && !event.target.closest("a")) playFrom(Number(word.dataset.wordIndex));
});
useLatestButton.addEventListener("click", () => {
    if (pendingAnswer) renderAnswer(pendingAnswer);
});
window.addEventListener("pagehide", () => {
    stopPlayback();
    clearAudio();
});
if (speech?.addEventListener) speech.addEventListener("voiceschanged", refreshVoices);
else if (speech) speech.onvoiceschanged = refreshVoices;

async function connect() {
    if (!token) throw new Error("Missing session access token.");
    const settingsResponse = await fetch("/api/settings", { headers: { "x-read-aloud-token": token } });
    const preferences = await settingsResponse.json();
    if (!settingsResponse.ok) throw new Error(preferences.error || `Could not load settings (${settingsResponse.status}).`);
    savedSettings = preferences;
    openSettingsButton.disabled = false;
    speed.value = String(savedSettings.speed);
    refreshVoices();
    const response = await fetch("/api/state", { headers: { "x-read-aloud-token": token } });
    if (!response.ok) throw new Error(`Could not load the current answer (${response.status}).`);
    receiveState(await response.json());
    const events = new EventSource(`/events?token=${encodeURIComponent(token)}`);
    events.onmessage = event => {
        try { receiveState(JSON.parse(event.data)); }
        catch { status.textContent = "Received an invalid answer update."; }
    };
    events.onerror = () => {
        if (!isPlaying) status.textContent = "Connection interrupted. The displayed answer is still available.";
    };
    const voiceResponse = await fetch("/api/voices", { headers: { "x-read-aloud-token": token } });
    const result = await voiceResponse.json();
    if (!voiceResponse.ok) throw new Error(result.error);
    if (result.voices.length) {
        stopPlayback();
        windowsVoices = result.voices;
        refreshVoices();
    }
}

refreshVoices();
connect().catch(error => {
    status.textContent = error.message;
    updateControls();
});
