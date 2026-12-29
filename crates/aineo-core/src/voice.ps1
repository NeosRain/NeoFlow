# Constant program embedded in NeoFlow. User text never becomes PowerShell source.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $zh = $voice.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
    if (!$zh) { throw 'Missing offline Chinese voice' }
    $voice.SelectVoice($zh.VoiceInfo.Name)
    if ($env:NF_SILENT_TEST -eq '1') { $voice.SetOutputToNull() }
    function Test-CurrentSpeech {
        return [IO.File]::ReadAllText($env:NF_FLAG) -ceq $env:NF_RUN
    }
    if (Test-CurrentSpeech) {
        $job = $voice.SpeakAsync($env:NF_TEXT)
        while (!$job.IsCompleted) {
            if (!(Test-CurrentSpeech)) {
                $voice.SpeakAsyncCancelAll()
                break
            }
            Start-Sleep -Milliseconds 60
        }
    }
} finally {
    $voice.Dispose()
}