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
using System.Speech.Synthesis;

public sealed class LocalSpeech {
    public readonly List<double[]> marks = new List<double[]>();
    public string audio;

    public LocalSpeech(string voice, string text) {
        using (var stream = new MemoryStream())
        using (var speech = new SpeechSynthesizer()) {
            speech.SelectVoice(voice);
            speech.SetOutputToWaveStream(stream);
            speech.SpeakProgress += (sender, e) => {
                marks.Add(new double[] { e.CharacterPosition, e.AudioPosition.TotalSeconds });
            };
            speech.Speak(text);
            speech.SetOutputToNull();
            audio = Convert.ToBase64String(stream.ToArray());
        }
    }
}
'@
$result = [LocalSpeech]::new($request.voice, $request.text)
@{ audio = $result.audio; marks = $result.marks } | ConvertTo-Json -Depth 4 -Compress
