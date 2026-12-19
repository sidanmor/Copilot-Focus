$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$modernSpeechAvailable = $false
try {
    $null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
    $modernSpeechAvailable = $true
} catch [System.Management.Automation.RuntimeException] {
    # Older Windows versions keep using the legacy System.Speech voices.
}
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json

function Get-WindowsVoices {
    $speech = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    try {
        $legacy = @($speech.GetInstalledVoices() | Where-Object Enabled | ForEach-Object {
            @{
                id = "sapi:$($_.VoiceInfo.Name)"
                name = $_.VoiceInfo.Name
                lang = $_.VoiceInfo.Culture.Name
                engine = "windows-sapi"
            }
        })
    } finally { $speech.Dispose() }

    $modern = @()
    if ($modernSpeechAvailable) {
        $modern = @([Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | ForEach-Object {
            @{
                id = "winrt:$($_.Id)"
                name = $_.DisplayName
                lang = $_.Language
                engine = "windows-modern"
            }
        })
    }
    return @($legacy + $modern)
}

function Invoke-WinRtOperation($operation) {
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
        Where-Object {
            $_.Name -eq "AsTask" -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1
        } | Select-Object -First 1
    $task = $asTask.MakeGenericMethod(
        [Windows.Media.SpeechSynthesis.SpeechSynthesisStream]
    ).Invoke($null, @($operation))
    if (-not $task.Wait([TimeSpan]::FromSeconds(60))) {
        throw "Windows speech synthesis timed out."
    }
    if ($task.IsFaulted) { throw $task.Exception.GetBaseException() }
    return $task.Result
}

if ($request.list) {
    ConvertTo-Json -InputObject (Get-WindowsVoices) -Compress
    return
}

if ($request.voice.StartsWith("winrt:")) {
    if (-not $modernSpeechAvailable) {
        throw "Newer Windows speech voices are unavailable on this version of Windows."
    }
    $synthesizer = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::new()
    try {
        $voiceId = $request.voice.Substring(6)
        $voice = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices |
            Where-Object { $_.Id -ceq $voiceId } | Select-Object -First 1
        if (-not $voice) { throw "The selected Windows voice is no longer installed." }
        $synthesizer.Voice = $voice
        $stream = Invoke-WinRtOperation ($synthesizer.SynthesizeTextToStreamAsync($request.text))
        $audioStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
        try {
            $memory = [System.IO.MemoryStream]::new()
            try {
                $audioStream.CopyTo($memory)
                $audio = $memory.ToArray()
            } finally { $memory.Dispose() }
        } finally { $audioStream.Dispose(); $stream.Dispose() }
        @{
            audio = [Convert]::ToBase64String($audio)
            marks = @()
        } | ConvertTo-Json -Depth 4 -Compress
    } finally { $synthesizer.Dispose() }
    return
}

Add-Type -ReferencedAssemblies ([System.Speech.Synthesis.SpeechSynthesizer].Assembly.Location) -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Speech.AudioFormat;
using System.Speech.Synthesis;

public sealed class LocalSpeech {
    public readonly List<double[]> marks = new List<double[]>();
    public string audio;

    public LocalSpeech(string voice, string text) {
        using (var stream = new MemoryStream())
        using (var speech = new SpeechSynthesizer()) {
            speech.SelectVoice(voice);
            // Match the word timestamp clock instead of the voice's default WAV format.
            const int sampleRate = 16000, channels = 1, bits = 16, blockSize = channels * bits / 8;
            speech.SetOutputToAudioStream(stream, new SpeechAudioFormatInfo(sampleRate, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
            speech.SpeakProgress += (sender, e) => {
                marks.Add(new double[] { e.CharacterPosition, e.AudioPosition.TotalSeconds });
            };
            speech.Speak(text);
            speech.SetOutputToNull();
            using (var wave = new MemoryStream())
            using (var writer = new BinaryWriter(wave)) {
                writer.Write(0x46464952); // RIFF
                writer.Write(36 + (int)stream.Length);
                writer.Write(0x45564157); // WAVE
                writer.Write(0x20746d66); // fmt
                writer.Write(16);
                writer.Write((short)1);
                writer.Write((short)channels);
                writer.Write(sampleRate);
                writer.Write(sampleRate * blockSize);
                writer.Write((short)blockSize);
                writer.Write((short)bits);
                writer.Write(0x61746164); // data
                writer.Write((int)stream.Length);
                stream.Position = 0;
                stream.CopyTo(wave);
                audio = Convert.ToBase64String(wave.ToArray());
            }
        }
    }
}
'@
$voiceName = $request.voice.Substring(5)
$result = [LocalSpeech]::new($voiceName, $request.text)
@{ audio = $result.audio; marks = $result.marks } | ConvertTo-Json -Depth 4 -Compress
