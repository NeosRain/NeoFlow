#requires -Version 5.1
# 一次调用只生成一条通知。成功返回 CLI 给出的 JSON 入队编号。
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Source,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Key,
    [Parameter(ValueFromPipeline)][Alias('Message')][AllowEmptyString()][string]$Text,
    [ValidateNotNullOrEmpty()][string]$Exe
)

begin {
    $ErrorActionPreference = 'Stop'
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    $lines = [Collections.Generic.List[string]]::new()
    $hasText = $PSBoundParameters.ContainsKey('Text')
    if ($hasText) { $lines.Add($Text) }
    # .NET Framework 没有 ArgumentList。只传无空白或引号的两个标识，正文单独走 UTF-8 标准输入。
    if ($Source -match '[\s\p{Cc}"@/\\]' -or $Key -match '[\s\p{Cc}"]') {
        throw '来源或稳定编号无效，请使用不含空白、控制符和双引号的标识。'
    }
    if (-not $PSBoundParameters.ContainsKey('Exe')) {
        try {
            $linkFile = Join-Path $PSScriptRoot 'link.json'
            $config = [IO.File]::ReadAllText($linkFile, $utf8) | ConvertFrom-Json
        } catch {
            throw '无法读取同目录的 NeoFlow 连接配置。'
        }
        if ($config.enabled -isnot [bool] -or -not $config.enabled) {
            throw 'NeoFlow 消息中心未启用。'
        }
        $Exe = $config.exe
    }
    if ($Exe -notmatch '^[A-Za-z]:[\\/].+\.exe$' -or -not [IO.File]::Exists($Exe)) {
        throw '需要有效的本机 NeoFlow 程序完整路径。'
    }
}

process {
    if (-not $hasText -and $PSBoundParameters.ContainsKey('Text')) {
        $lines.Add($Text)
    }
}

end {
    if ($lines.Count -eq 0 -and [Console]::IsInputRedirected) {
        # powershell.exe -File 收到的是字节流，不依赖系统控制台代码页。
        $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8, $true)
        try { $lines.Add($reader.ReadToEnd()) } finally { $reader.Dispose() }
    }
    $body = [string]::Join([Environment]::NewLine, $lines)
    if ([string]::IsNullOrWhiteSpace($body)) { throw '请提供通知正文。' }

    $process = [Diagnostics.Process]::new()
    $info = $process.StartInfo
    $info.FileName = [IO.Path]::GetFullPath($Exe)
    $info.WorkingDirectory = [IO.Path]::GetDirectoryName($info.FileName)
    $info.EnvironmentVariables['NEOFLOW_HOME'] = $info.WorkingDirectory
    $info.Arguments = "message notify --source=$Source --key=$Key"
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $utf8
    $info.StandardErrorEncoding = $utf8
    try {
        [void]$process.Start()
        $result = $process.StandardOutput.ReadToEndAsync()
        $errorResult = $process.StandardError.ReadToEndAsync()
        $bytes = $utf8.GetBytes($body)
        $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        $process.StandardInput.Close()
        if (-not $process.WaitForExit(30000)) {
            $process.Kill()
            throw '入队结果不明，请核对后沿用原编号重试。'
        }
        if ($process.ExitCode -ne 0) {
            throw ('NeoFlow 通知未入队。' + $errorResult.Result.Trim())
        }
        $receipt = $result.Result.Trim()
        if (($receipt | ConvertFrom-Json).id -cnotmatch '^N[1-9][0-9]*$') {
            throw '未收到有效的 NeoFlow 通知编号。'
        }
        $receipt
    } finally {
        $process.Dispose()
    }
}
