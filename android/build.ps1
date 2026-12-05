#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName = 'Build')]
param(
    [Parameter(ParameterSetName = 'Run')][switch]$Run,
    [Parameter(ParameterSetName = 'Logs')][switch]$Logs
)

$ErrorActionPreference = 'Stop'
$package = 'me.log2u.qt.worlds.debug'
$apk = Join-Path $PSScriptRoot 'app/build/outputs/apk/debug/app-debug.apk'
$oldJava = $env:JAVA_HOME
$oldSdk = $env:ANDROID_HOME

Push-Location -LiteralPath $PSScriptRoot
try {
    if (!$env:ANDROID_HOME) {
        if ($env:ANDROID_SDK_ROOT) {
            $env:ANDROID_HOME = $env:ANDROID_SDK_ROOT
        } elseif ($env:LOCALAPPDATA) {
            $sdk = Join-Path $env:LOCALAPPDATA 'Android/Sdk'
            if (Test-Path -LiteralPath $sdk -PathType Container) { $env:ANDROID_HOME = $sdk }
        }
    }

    if (!$Logs) {
        if (!$env:JAVA_HOME -and $env:ProgramFiles) {
            $jbr = Join-Path $env:ProgramFiles 'Android/Android Studio/jbr'
            if (Test-Path -LiteralPath (Join-Path $jbr 'bin/java.exe')) { $env:JAVA_HOME = $jbr }
        }
        $gradleArgs = @(':app:assembleDebug')
        if ($PSScriptRoot -match '[^\x00-\x7F]') {
            $gradleArgs += '-Pandroid.overridePathCheck=true'
        }
        & .\gradlew.bat @gradleArgs
        if ($LASTEXITCODE -ne 0) { throw '빌드에 실패했습니다. 위의 Gradle 오류를 확인하세요.' }
        if (!(Test-Path -LiteralPath $apk -PathType Leaf)) { throw "APK를 찾을 수 없습니다. $apk" }
        Write-Host "APK  $apk"
    }

    if ($Run -or $Logs) {
        $adb = if ($env:ANDROID_HOME) { Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe' }
        if (!$adb -or !(Test-Path -LiteralPath $adb -PathType Leaf)) {
            $adb = (Get-Command adb.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
        }
        if (!$adb) { throw 'Android SDK Platform-Tools를 설치하고 ANDROID_HOME에 SDK 경로를 지정하세요.' }
        $state = & $adb -d get-state
        if ($LASTEXITCODE -ne 0 -or $state -ne 'device') {
            throw 'USB 디버깅을 켠 휴대폰 한 대를 연결하고 폰의 USB 디버깅 허용 창을 승인하세요.'
        }
    }

    if ($Run) {
        & $adb -d install -r $apk
        if ($LASTEXITCODE -ne 0) {
            throw '설치에 실패했습니다. INSTALL_FAILED_UPDATE_INCOMPATIBLE이면 기존 테스트 앱과 서명이 다릅니다. 모바일 출시 가이드의 재설치 안내를 확인하세요.'
        }
        $started = & $adb -d shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p $package
        $startExit = $LASTEXITCODE
        $started | Out-Host
        if ($startExit -ne 0 -or $started -match '^Error') { throw 'QT 월드 시작에 실패했습니다. -Logs로 확인하세요.' }
    }

    if ($Logs) {
        $launcher = & $adb -d logcat -d -b main -v brief 'QTWorldsLauncher:I' '*:S'
        if ($LASTEXITCODE -ne 0) { throw '휴대폰에서 QT 월드의 시작 기록을 가져올 수 없습니다.' }
        $launcher | Where-Object { $_ -match '/QTWorldsLauncher\s*\(' } | Select-Object -Last 10
        $entries = & $adb -d logcat -d -b crash -v long 'AndroidRuntime:E' '*:S'
        if ($LASTEXITCODE -ne 0) { throw '휴대폰에서 앱 종료 기록을 가져올 수 없습니다.' }
        $processLine = '(?m)^Process:\s*' + [regex]::Escape($package) + ',\s*PID:'
        $crashes = ($entries -join "`n") -split '(?m)(?=^\[\s+\d)' | Where-Object { $_ -match $processLine }
        if ($crashes) { $crashes | Select-Object -Last 1 }
        else { Write-Host '휴대폰에 남아 있는 QT 월드의 AndroidRuntime 종료 기록이 없습니다.' }
    }
} finally {
    $env:JAVA_HOME = $oldJava
    $env:ANDROID_HOME = $oldSdk
    Pop-Location
}
