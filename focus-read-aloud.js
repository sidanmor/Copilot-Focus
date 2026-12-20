import { markSpeechWords, skipTime, wordIndexAtOffset, wordIndexAtTime } from "./extensions/read-aloud/answer.mjs";

const speedOptions = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function element(tag, className = "", text) {
    const value = document.createElement(tag);
    value.className = className;
    if (text !== undefined) value.textContent = text;
    return value;
}

function icon(path, viewBox = "0 0 16 16") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("aria-hidden", "true");
    const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
    shape.setAttribute("d", path);
    svg.append(shape);
    return svg;
}

export function createFocusReadAloud(request) {
    const speech = window.speechSynthesis;
    const audio = new Audio();
    let entries = new Map(), pendingEntries;
    let currentSessionId, active;
    let windowsVoices = [], voices = [], selectedVoice;
    let savedSettings, selectedVoiceId, speed = 1, includeOnlineVoices = false;
    let voiceManuallyChanged = false, loading = true;
    let loadWarning = "";
    let popoverSequence = 0;
    let audioUrl, audioVoice, audioRequest, markerFrame;
    let pendingSeekWord;
    let marks = [];
    let playbackGeneration = 0;

    function findPreferredVoice() {
        if (!savedSettings) return undefined;
        return voices.find(voice => savedSettings.voiceId && voice.id === savedSettings.voiceId) ||
            voices.find(voice => voice.name === savedSettings.voiceName && voice.lang === savedSettings.voiceLang);
    }

    function refreshVoices() {
        const previousVoice = selectedVoice?.id || selectedVoiceId;
        const installedNames = new Set(windowsVoices.map(voice => `${voice.name}\0${voice.lang}`));
        const browserVoices = speech?.getVoices() || [];
        const browserOptions = browserVoices
            .filter(voice => voice.localService === true ||
                (includeOnlineVoices && voice.localService === false))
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
        selectedVoice = (voiceManuallyChanged && voices.find(voice => voice.id === previousVoice)) ||
            findPreferredVoice() ||
            voices.find(voice => voice.engine === "windows-sapi" || voice.engine === "windows-modern") ||
            voices[0];
        selectedVoiceId = selectedVoice?.id;
        updateControls();
    }

    function setStatus(message) {
        if (active?.entry) active.entry.status.textContent = message;
    }

    function stopMarkerFrames() {
        if (markerFrame !== undefined) cancelAnimationFrame(markerFrame);
        markerFrame = undefined;
    }

    function setActiveWord(entry, index, scroll = false) {
        if (!entry.ranges.length) return;
        const bounded = Math.max(-1, Math.min(index, entry.ranges.length - 1));
        if (entry.wordElements[entry.currentWord]) {
            entry.wordElements[entry.currentWord].classList.remove("active");
        }
        entry.currentWord = bounded;
        entry.wordElements[bounded]?.classList.add("active");
        if (scroll) entry.wordElements[bounded]?.scrollIntoView({ block: "nearest", inline: "nearest" });
        updateControls();
    }

    function syncAudioPosition() {
        if (!audioUrl || !active) return;
        const word = wordIndexAtTime(marks, audio.currentTime);
        if (word !== active.entry.currentWord) setActiveWord(active.entry, word, active.isPlaying);
    }

    function updateControls() {
        for (const entry of entries.values()) {
            const selected = active?.entry === entry;
            const playing = selected && active.isPlaying;
            entry.playButton.disabled = loading || !voices.length || !entry.ranges.length;
            entry.playButton.setAttribute("aria-label", playing ? "Stop reading aloud" : "Read this answer aloud");
            entry.playButton.title = playing ? "Stop reading aloud" : "Read this answer aloud";
            entry.playButton.replaceChildren(icon(playing ? "M4 4h8v8H4z" : "M4 2.5a.75.75 0 0 1 1.15-.63l8.25 5.5a.75.75 0 0 1 0 1.25l-8.25 5.5A.75.75 0 0 1 4 13.5z"));
            entry.position.max = String(Math.max(0, entry.ranges.length - 1));
            entry.position.value = String(Math.max(0, entry.currentWord));
            entry.positionValue.value = entry.ranges.length
                ? `${Math.max(0, entry.currentWord) + 1} / ${entry.ranges.length}` : "0 / 0";
            entry.position.disabled = !entry.ranges.length;
            entry.speed.value = String(speed);
            entry.voice.replaceChildren();
            for (const voice of voices) {
                const option = element("option", "", `${voice.name} (${voice.lang})${voice.engine === "windows-modern" ? " — Windows" :
                    voice.engine === "browser-online" ? " — online" : ""}`);
                option.value = voice.id;
                entry.voice.append(option);
            }
            entry.voice.value = selectedVoice?.id || "";
            entry.voice.disabled = loading || !voices.length;
            entry.online.checked = includeOnlineVoices;
            entry.warning.textContent = loading ? "Loading speech voices…" :
                loadWarning || (!voices.length ? "No speech voices are available in this canvas." : "");
            entry.warning.hidden = !loading && !!voices.length && !loadWarning;
            const seekable = selected && audioUrl && Number.isFinite(audio.duration) && audio.duration > 0;
            entry.back.disabled = !seekable || audio.currentTime <= 0;
            entry.forward.disabled = !seekable || audio.currentTime >= audio.duration;
            if (selected && !voices.length && loadWarning) entry.status.textContent = loadWarning;
        }
    }

    function stopPlayback() {
        playbackGeneration++;
        audioRequest?.abort();
        audioRequest = undefined;
        const wasPlaying = active?.isPlaying;
        if (active) {
            active.isPlaying = false;
            active.playingVoice = undefined;
            active.entry.status.textContent = "";
        }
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
        audioVoice = undefined;
        marks = [];
        pendingSeekWord = undefined;
        updateControls();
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

    function updateMarkerFrame() {
        markerFrame = undefined;
        if (!audioUrl || audio.paused || audio.ended) return;
        syncAudioPosition();
        markerFrame = requestAnimationFrame(updateMarkerFrame);
    }

    function finishPlayback() {
        if (!active) return;
        active.isPlaying = false;
        active.playingVoice = undefined;
        updateControls();
        active.entry.status.textContent = "";
    }

    function playFrom(index) {
        if (!active || !selectedVoice) return;
        if (selectedVoice.engine.startsWith("windows-")) {
            void playLocal(index);
            return;
        }
        if (!speech || typeof SpeechSynthesisUtterance !== "function") {
            setStatus("Speech synthesis is not available in this canvas browser.");
            return;
        }
        if (!active.entry.ranges.length) return;
        stopPlayback();
        clearAudio();
        const entry = active.entry;
        const generation = ++playbackGeneration;
        setActiveWord(entry, Math.max(0, index), true);
        const start = entry.ranges[entry.currentWord].start;
        const utterance = new SpeechSynthesisUtterance(entry.spokenText.slice(start));
        utterance.voice = selectedVoice.browserVoice;
        utterance.rate = speed;
        active.playingVoice = selectedVoice;
        active.isPlaying = true;
        updateControls();
        setStatus("Reading aloud.");
        utterance.onboundary = event => {
            if (generation !== playbackGeneration || event.name !== "word" ||
                !Number.isFinite(event.charIndex) || !active) return;
            const next = wordIndexAtOffset(active.entry.ranges, start + event.charIndex);
            if (next >= 0) setActiveWord(active.entry, next, true);
        };
        utterance.onend = () => {
            if (generation === playbackGeneration) finishPlayback();
        };
        utterance.onerror = event => {
            if (generation !== playbackGeneration || !active) return;
            finishPlayback();
            setStatus(`Speech stopped: ${event.error || "voice error"}.`);
        };
        try { speech.speak(utterance); }
        catch (error) {
            finishPlayback();
            setStatus(`Speech stopped: ${error.message}`);
        }
    }

    async function playLocal(index) {
        if (!active || !selectedVoice?.engine.startsWith("windows-")) return;
        stopPlayback();
        const entry = active.entry;
        const voice = selectedVoice;
        if (audioVoice && audioVoice.id !== voice.id) clearAudio();
        const generation = playbackGeneration;
        active.isPlaying = true;
        active.playingVoice = voice;
        updateControls();
        try {
            if (!audioUrl) {
                if (index !== undefined) setActiveWord(entry, index, true);
                const controller = new AbortController();
                audioRequest = controller;
                setStatus("Preparing local audio…");
                const rendered = await request("read_aloud_audio",
                    { voice: voice.id, text: entry.spokenText }, controller.signal);
                if (generation !== playbackGeneration || active?.entry.key !== entry.key ||
                    active.entry.messageText !== entry.messageText) return;
                audioRequest = undefined;
                const currentEntry = active.entry;
                index = Math.max(0, currentEntry.currentWord);
                marks = rendered.marks.map(([offset, time]) =>
                    ({ word: wordIndexAtOffset(currentEntry.ranges, offset), time }))
                    .filter(mark => mark.word >= 0);
                const bytes = Uint8Array.from(atob(rendered.audio), char => char.charCodeAt(0));
                audioUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
                audioVoice = voice;
                audio.src = audioUrl;
            }
            if (index !== undefined || audio.ended || audio.currentTime >= audio.duration) {
                const target = index ?? 0;
                if (voice.engine === "windows-modern" && !marks.length) pendingSeekWord = target;
                else seekToWord(target);
            }
            audio.playbackRate = speed;
            await audio.play();
            if (generation === playbackGeneration) setStatus("Reading aloud.");
        } catch (error) {
            if (generation !== playbackGeneration || error.name === "AbortError") return;
            stopPlayback();
            setStatus(`Speech stopped: ${error.message}`);
        }
    }

    function readEntry(entry, index) {
        if (active?.entry !== entry) {
            stopPlayback();
            clearAudio();
            active = { entry, isPlaying: false, playingVoice: undefined };
        }
        playFrom(index);
    }

    function addControls(entry, label) {
        const actions = element("div", "read-aloud-actions");
        const status = element("span", "read-aloud-status");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        const playButton = element("button", "icon-button read-aloud-play");
        playButton.type = "button";
        playButton.addEventListener("click", () => {
            if (active?.entry === entry && active.isPlaying) {
                stopPlayback();
                return;
            }
            const resumeAudio = active?.entry === entry && audioUrl && audioVoice?.id === selectedVoice?.id;
            const start = entry.currentWord >= entry.ranges.length - 1 ? 0 : Math.max(0, entry.currentWord);
            readEntry(entry, resumeAudio ? undefined : start);
        });

        const more = element("button", "icon-button read-aloud-more");
        more.type = "button";
        more.setAttribute("aria-label", "More playback controls");
        more.setAttribute("aria-expanded", "false");
        more.title = "More playback controls";
        more.append(icon("M2 4h12M2 8h12M2 12h12M5 2v4m6 0v4m-4 0v4"));
        const panel = element("div", "read-aloud-control-panel");
        panel.id = `read-aloud-panel-${++popoverSequence}`;
        panel.setAttribute("popover", "auto");
        panel.setAttribute("role", "group");
        panel.setAttribute("aria-label", "Playback controls");
        more.setAttribute("popovertarget", panel.id);
        panel.addEventListener("toggle", () =>
            more.setAttribute("aria-expanded", String(panel.matches(":popover-open"))));
        more.addEventListener("click", () => requestAnimationFrame(() => {
            if (!panel.matches(":popover-open")) return;
            const rect = more.getBoundingClientRect();
            const bounds = panel.getBoundingClientRect();
            const top = Math.max(8, Math.min(rect.bottom + 4, innerHeight - bounds.height - 8));
            const left = Math.max(8, Math.min(rect.right - bounds.width, innerWidth - bounds.width - 8));
            panel.style.top = `${top}px`;
            panel.style.left = `${left}px`;
        }));
        const back = element("button", "button subtle-button read-aloud-skip", "−10");
        back.type = "button";
        back.setAttribute("aria-label", "Back 10 seconds");
        back.title = "Back 10 seconds";
        const forward = element("button", "button subtle-button read-aloud-skip", "+10");
        forward.type = "button";
        forward.setAttribute("aria-label", "Forward 10 seconds");
        forward.title = "Forward 10 seconds";
        back.addEventListener("click", () => {
            if (audioUrl && Number.isFinite(audio.duration)) seekAudio(skipTime(audio.currentTime, audio.duration, -10));
        });
        forward.addEventListener("click", () => {
            if (audioUrl && Number.isFinite(audio.duration)) seekAudio(skipTime(audio.currentTime, audio.duration, 10));
        });
        const positionLabel = element("label", "read-aloud-position");
        const positionHeading = element("span", "", "Position");
        const positionValue = element("output", "", "0 / 0");
        const position = element("input");
        position.type = "range";
        position.min = "0";
        position.max = "0";
        position.step = "1";
        position.setAttribute("aria-label", "Answer position");
        positionLabel.append(positionHeading, positionValue, position);
        position.addEventListener("input", () => {
            setActiveWord(entry, Number(position.value));
            if (active?.entry === entry && audioUrl && audioVoice?.engine.startsWith("windows-")) {
                if (pendingSeekWord !== undefined) pendingSeekWord = entry.currentWord;
                else seekToWord(entry.currentWord);
            }
        });
        position.addEventListener("change", () => {
            if (active?.entry === entry && active.isPlaying && !selectedVoice?.engine.startsWith("windows-")) {
                playFrom(entry.currentWord);
            }
        });

        const speedLabel = element("label", "read-aloud-setting");
        speedLabel.append(element("span", "", "Speed"));
        const speedSelect = element("select");
        for (const value of speedOptions) {
            const option = element("option", "", `${value}×`);
            option.value = String(value);
            speedSelect.append(option);
        }
        speedLabel.append(speedSelect);
        speedSelect.addEventListener("change", () => {
            speed = Number(speedSelect.value);
            if (active?.isPlaying) {
                if (audioUrl && audioVoice?.engine.startsWith("windows-")) audio.playbackRate = speed;
                else playFrom(Math.max(0, active.entry.currentWord));
            }
            updateControls();
        });

        const voiceLabel = element("label", "read-aloud-setting");
        voiceLabel.append(element("span", "", "Voice"));
        const voiceSelect = element("select");
        voiceSelect.setAttribute("aria-label", "Voice");
        voiceLabel.append(voiceSelect);
        voiceSelect.addEventListener("change", () => {
            const voiceId = voiceSelect.value;
            const wasPlaying = !!active?.isPlaying;
            if (wasPlaying) stopPlayback();
            clearAudio();
            selectedVoiceId = voiceId;
            selectedVoice = voices.find(voice => voice.id === selectedVoiceId);
            voiceManuallyChanged = true;
            updateControls();
            if (wasPlaying && active) playFrom(Math.max(0, active.entry.currentWord));
        });

        const onlineLabel = element("label", "read-aloud-online");
        const online = element("input");
        online.type = "checkbox";
        onlineLabel.append(online, element("span", "", "Include online voices (answer text may leave your device)"));
        online.addEventListener("change", () => {
            const wasPlayingOnline = active?.isPlaying && active.playingVoice?.engine === "browser-online";
            includeOnlineVoices = online.checked;
            if (!includeOnlineVoices && wasPlayingOnline) {
                stopPlayback();
                clearAudio();
            }
            refreshVoices();
            if (!selectedVoice) setStatus("No speech voices are available in this canvas.");
        });
        const warning = element("p", "read-aloud-warning");
        warning.setAttribute("role", "status");
        panel.append(positionLabel, speedLabel, voiceLabel, onlineLabel, warning);
        actions.append(playButton, back, forward, more);
        document.body.append(panel);
        label.append(actions, status);
        Object.assign(entry, { playButton, status, more, back, forward, position, positionValue,
            speed: speedSelect, voice: voiceSelect, online, warning, panel });
    }

    function beginRender() {
        pendingEntries = new Map();
    }

    function attach(message, content, label, sessionId) {
        if (typeof message.id !== "string" || !message.id) return;
        const entry = {
            key: JSON.stringify([sessionId, message.id]),
            sessionId,
            messageId: message.id,
            messageText: message.content,
            ...markSpeechWords(content, "read-aloud-word"),
            currentWord: 0,
        };
        pendingEntries.set(entry.key, entry);
        addControls(entry, label);
        content.addEventListener("click", event => {
            const word = event.target.closest(".read-aloud-word");
            if (!word || event.target.closest("a") || entry.playButton.disabled ||
                window.getSelection()?.isCollapsed === false) return;
            readEntry(entry, Number(word.dataset.wordIndex));
        });
    }

    function finishRender(sessionId) {
        const nextEntries = pendingEntries || new Map();
        pendingEntries = undefined;
        for (const [key, entry] of entries) {
            if (nextEntries.get(key) !== entry) entry.panel.remove();
        }
        entries = nextEntries;
        if (active) {
            const next = entries.get(JSON.stringify([sessionId, active.entry.messageId]));
            if (sessionId !== currentSessionId || !next || next.messageText !== active.entry.messageText) {
                stopPlayback();
                clearAudio();
                active = undefined;
            } else {
                next.currentWord = active.entry.currentWord;
                active.entry = next;
                if (next.wordElements[next.currentWord]) next.wordElements[next.currentWord].classList.add("active");
            }
        }
        updateControls();
    }

    function selectSession(sessionId) {
        if (currentSessionId === sessionId) return;
        stopPlayback();
        clearAudio();
        active = undefined;
        for (const entry of entries.values()) entry.panel.remove();
        entries = new Map();
        pendingEntries = undefined;
        currentSessionId = sessionId;
    }

    async function initialize() {
        const [settingsResult, voicesResult] = await Promise.allSettled([
            request("read_aloud_settings"),
            request("read_aloud_voices"),
        ]);
        if (settingsResult.status === "fulfilled") {
            savedSettings = settingsResult.value;
            speed = savedSettings.speed;
        } else {
            loadWarning = `Playback defaults unavailable: ${settingsResult.reason.message}`;
        }
        if (voicesResult.status === "fulfilled") windowsVoices = voicesResult.value.voices || [];
        else loadWarning = [loadWarning, `Windows voices unavailable: ${voicesResult.reason.message}`].filter(Boolean).join(" ");
        loading = false;
        refreshVoices();
        if (speech?.addEventListener) speech.addEventListener("voiceschanged", refreshVoices);
        else if (speech) speech.onvoiceschanged = refreshVoices;
    }

    audio.addEventListener("loadedmetadata", () => {
        if (audioVoice?.engine === "windows-modern" && !marks.length &&
            active && Number.isFinite(audio.duration)) {
            marks = active.entry.ranges.map(({ start }, word) => ({
                word, time: audio.duration * start / Math.max(1, active.entry.spokenText.length),
            }));
            if (pendingSeekWord !== undefined) {
                const target = pendingSeekWord;
                pendingSeekWord = undefined;
                seekToWord(target);
            } else syncAudioPosition();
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
    window.addEventListener("pagehide", () => {
        stopPlayback();
        clearAudio();
        for (const entry of entries.values()) entry.panel.remove();
    });

    return { initialize, beginRender, attach, finishRender, selectSession };
}
