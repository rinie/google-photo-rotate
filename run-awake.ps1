# Runs a command while asking Windows not to idle-sleep (like a media player does); settings are not changed.
#   powershell -File run-awake.ps1 node gphotos.js --list logs\gphotos-folders.txt
Add-Type -Namespace Win32 -Name Power -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);
'@
$ES_CONTINUOUS = [uint32]"0x80000000"; $ES_SYSTEM_REQUIRED = [uint32]1
[void][Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)
try {
  $exe = $args[0]; $rest = @($args | Select-Object -Skip 1)
  & $exe @rest
  $code = $LASTEXITCODE
} finally {
  [void][Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS)
}
exit $code
