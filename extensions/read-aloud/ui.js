import { wordIndexAtOffset, wordRanges } from "./answer.mjs";

const token = new URLSearchParams(location.search).get("token");
const status = document.querySelector("#status");
const answerPanel = document.querySelector("#answer");
const playButton = document.querySelector("#play");
const stopButton = document.querySelector("#stop");
const voiceSelect = document.querySelector("#voice");
const speed = document.querySelector("#speed");
const speedValue = document.querySelector("#speed-value");
const position = document.querySelector("#position");
const positionValue = document.querySelector("#position-value");
const newAnswerNotice = document.querySelector("#new-answer");
const useLatestButton = document.querySelector("#use-latest");
const speech = window.speechSynthesis;

let currentAnswer;
let pendingAnswer;
let ranges = [];
let wordElements = [];
let currentWord = -1;
let voices = [];
let selectedVoice;
let revision = -1;
let isPlaying = false;
let playbackGeneration = 0;

function updateControls() {
    const supported = speech && typeof SpeechSynthesisUtterance === "function";
    const canRead = supported && currentAnswer && ranges.length && voices.length;
    playButton.disabled = !canRead;
    playButton.textContent = isPlaying ? "Restart here" : "Read aloud";
    stopButton.disabled = !isPlaying;
    voiceSelect.disabled = !voices.length || !supported;
    position.disabled = !ranges.length;
}

function showStatus() {
    if (!speech || typeof SpeechSynthesisUtterance !== "function") {
        status.textContent = "Speech synthesis is not available in this canvas browser.";
    } else if (!voices.length) {
        status.textContent = "No local speech voices are available on this device.";
    } else if (!currentAnswer) {
        status.textContent = "No completed assistant answer is available yet.";
    } else if (!isPlaying) {
        status.textContent = "Ready. Choose a voice and press Read aloud.";
    }
}

function setActiveWord(index, scroll = false) {
    if (!ranges.length) return;
    const bounded = Math.max(0, Math.min(index, ranges.length - 1));
    if (wordElements[currentWord]) wordElements[currentWord].classList.remove("active");
    currentWord = bounded;
    wordElements[currentWord]?.classList.add("active");
    position.value = String(currentWord);
    positionValue.value = `${currentWord + 1} / ${ranges.length}`;
    if (scroll) wordElements[currentWord]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderAnswer(answer) {
    stopPlayback();
    currentAnswer = answer;
    pendingAnswer = undefined;
    currentWord = -1;
    ranges = wordRanges(answer.text);
    wordElements = [];
    position.max = String(Math.max(0, ranges.length - 1));
    position.value = "0";
    positionValue.value = ranges.length ? `1 / ${ranges.length}` : "0 / 0";
    newAnswerNotice.hidden = true;

    const text = answer.text;
    const fragment = document.createDocumentFragment();
    let offset = 0;
    for (let index = 0; index < ranges.length; index++) {
        const range = ranges[index];
        if (range.start > offset) fragment.append(document.createTextNode(text.slice(offset, range.start)));
        const word = document.createElement("span");
        word.className = "word";
        word.dataset.wordIndex = String(index);
        word.textContent = text.slice(range.start, range.end);
        fragment.append(word);
        wordElements.push(word);
        offset = range.end;
    }
    if (offset < text.length) fragment.append(document.createTextNode(text.slice(offset)));
    answerPanel.replaceChildren(fragment);
    updateControls();
    showStatus();
}

function receiveState(state) {
    if (!state || !Number.isInteger(state.revision) || state.revision < revision) return;
    revision = state.revision;
    if (!state.answer) {
        if (!currentAnswer) showStatus();
        return;
    }
    if (state.answer.id === currentAnswer?.id && state.answer.text === currentAnswer?.text) return;
    if (isPlaying) {
        pendingAnswer = state.answer;
        newAnswerNotice.hidden = false;
        return;
    }
    renderAnswer(state.answer);
}

function refreshVoices() {
    const previousVoice = selectedVoice?.voiceURI;
    voices = speech?.getVoices().filter(voice => voice.localService === true) || [];
    voiceSelect.replaceChildren();
    voices.forEach((voice, index) => {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = `${voice.name} (${voice.lang})`;
        voiceSelect.append(option);
    });
    selectedVoice = voices.find(voice => voice.voiceURI === previousVoice) || voices[0];
    if (selectedVoice) voiceSelect.value = String(voices.indexOf(selectedVoice));
    updateControls();
    if (!isPlaying) showStatus();
}

function playFrom(index) {
    if (!currentAnswer || !ranges.length || !voices.length || !speech) return;
    playbackGeneration++;
    const generation = playbackGeneration;
    speech.cancel();
    setActiveWord(index, true);
    const start = ranges[currentWord].start;
    const utterance = new SpeechSynthesisUtterance(currentAnswer.text.slice(start));
    utterance.voice = selectedVoice;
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
        isPlaying = false;
        updateControls();
        showStatus();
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
    speech?.cancel();
    isPlaying = false;
    updateControls();
}

playButton.addEventListener("click", () => playFrom(currentWord < 0 ? 0 : currentWord));
stopButton.addEventListener("click", () => {
    stopPlayback();
    showStatus();
});
voiceSelect.addEventListener("change", () => {
    selectedVoice = voices[Number(voiceSelect.value)];
    if (isPlaying) playFrom(currentWord);
});
speed.addEventListener("input", () => {
    speedValue.value = `${speed.value}×`;
});
speed.addEventListener("change", () => {
    if (isPlaying) playFrom(currentWord);
});
position.addEventListener("input", () => setActiveWord(Number(position.value)));
position.addEventListener("change", () => {
    if (isPlaying) playFrom(currentWord);
});
answerPanel.addEventListener("click", event => {
    const word = event.target.closest("[data-word-index]");
    if (word) playFrom(Number(word.dataset.wordIndex));
});
useLatestButton.addEventListener("click", () => {
    if (pendingAnswer) renderAnswer(pendingAnswer);
});
window.addEventListener("beforeunload", stopPlayback);
if (speech?.addEventListener) speech.addEventListener("voiceschanged", refreshVoices);
else if (speech) speech.onvoiceschanged = refreshVoices;

async function connect() {
    if (!token) throw new Error("Missing session access token.");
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
}

speedValue.value = `${speed.value}×`;
refreshVoices();
connect().catch(error => {
    status.textContent = error.message;
    updateControls();
});
