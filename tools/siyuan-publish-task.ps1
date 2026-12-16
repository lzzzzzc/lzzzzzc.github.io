[CmdletBinding(DefaultParameterSetName = 'Install')]
param(
    [Parameter(ParameterSetName = 'Install')][switch]$Install,
    [Parameter(Mandatory, ParameterSetName = 'Run')][switch]$Run,
    [string]$NodePath = (Get-Command node.exe -ErrorAction Stop).Source
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$state = Join-Path $repo '.siyuan-publish'
$publisher = Join-Path $PSScriptRoot 'siyuan-publish.mjs'
$taskName = 'ZhisLog-SiyuanPublish'

if ($Run) {
    New-Item -ItemType Directory -Path $state -Force | Out-Null
    $log = Join-Path $state 'publish.log'
    if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 1048576) {
        Move-Item -LiteralPath $log -Destination (Join-Path $state 'publish.previous.log') -Force
    }
    $ErrorActionPreference = 'Continue'
    & $NodePath $publisher --publish 2>&1 | ForEach-Object { $_.ToString() } |
        Out-File -LiteralPath $log -Encoding UTF8 -Append
    exit $LASTEXITCODE
}

if (-not $Install) { throw 'Use -Install to register the task.' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$start = (Get-Date).AddMinutes(1).ToString('yyyy-MM-ddTHH:mm:ss')
$command = [Security.SecurityElement]::Escape((Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'))
$arguments = [Security.SecurityElement]::Escape(
    ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -Run -NodePath "{1}"' -f $PSCommandPath, $NodePath)
)
$workingDirectory = [Security.SecurityElement]::Escape($repo)
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Publish SiYuan documents with the blog tag to Zhi's Log.</Description></RegistrationInfo>
  <Triggers><TimeTrigger>
    <Repetition><Interval>PT10M</Interval></Repetition>
    <StartBoundary>$start</StartBoundary><Enabled>true</Enabled>
  </TimeTrigger></Triggers>
  <Principals><Principal id="Author">
    <UserId>$sid</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>
  </Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT15M</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author"><Exec>
    <Command>$command</Command><Arguments>$arguments</Arguments><WorkingDirectory>$workingDirectory</WorkingDirectory>
  </Exec></Actions>
</Task>
"@

Register-ScheduledTask -TaskName $taskName -Xml $xml -Force -ErrorAction Stop
