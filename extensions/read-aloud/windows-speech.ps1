$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($request.list) {
    $speech = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    try {
        $voices = @($speech.GetInstalledVoices() | Where-Object Enabled | ForEach-Object {
            @{ name = $_.VoiceInfo.Name; lang = $_.VoiceInfo.Culture.Name }
        })
        ConvertTo-Json -InputObject $voices -Compress
    } finally { $speech.Dispose() }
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
$result = [LocalSpeech]::new($request.voice, $request.text)
@{ audio = $result.audio; marks = $result.marks } | ConvertTo-Json -Depth 4 -Compress
