param([Parameter(Mandatory = $true)][string]$Exe)
$ErrorActionPreference = 'Stop'

$asked = $false
try {
    $exe = [IO.Path]::GetFullPath($Exe)

    $sha = [Security.Cryptography.SHA1]::Create()
    $hash = (($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($exe.ToLower())) | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 8)
    $name = "Project Leo [$hash]"

    $marker = Join-Path (Join-Path $PSScriptRoot 'runtime') 'fw_ok.txt'
    function Save-Marker { try { New-Item -ItemType Directory -Force -Path (Split-Path $marker) | Out-Null; Set-Content -Path $marker -Value $exe -Encoding ASCII } catch {} }

    function Rule-Exists {
        cmd /c "netsh advfirewall firewall show rule name=`"$name`" >nul 2>nul"
        return ($LASTEXITCODE -eq 0)
    }

    if (Rule-Exists) { Save-Marker; exit 0 }

    $prev = ""
    try { if (Test-Path $marker) { $prev = (Get-Content -Path $marker -Raw).Trim() } } catch {}

    $VT = $false
    try {
        $code = @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);
'@
        Add-Type -Namespace LeoFw -Name Con -MemberDefinition $code
        $h = [LeoFw.Con]::GetStdHandle(-11)
        $m = [uint32]0
        if ([LeoFw.Con]::GetConsoleMode($h, [ref]$m)) {
            if ([LeoFw.Con]::SetConsoleMode($h, [uint32]($m -bor 4))) { $VT = $true }
        }
    }
    catch {}

    $ESC = [char]27
    function Rgb($r, $g, $b) { if ($VT) { "${ESC}[38;2;${r};${g};${b}m" } else { '' } }
    $AMB = Rgb 245 166 35
    $GLD = Rgb 255 200 87
    $LNE = Rgb 120 84 20
    $TXT = Rgb 236 236 236
    $MUT = Rgb 140 140 140
    $GRN = Rgb 74 222 128
    $RED = Rgb 248 113 113
    $RST = if ($VT) { "${ESC}[0m" } else { '' }
    $BLD = if ($VT) { "${ESC}[1m" } else { '' }

    $CHK = [string][char]0x2713
    $CRS = [string][char]0x2717
    $DOT = [string][char]0x00B7
    $ARR = [string][char]0x203A
    $HR = [string][char]0x2500

    try { $W = [Math]::Max(56, [Math]::Min(75, $Host.UI.RawUI.WindowSize.Width - 4)) } catch { $W = 70 }
    $Rule = "  $LNE" + ($HR * $W) + $RST

    function P($s = '') { Write-Host $s }
    function Title($t) { P ''; P "  $AMB$BLD$t$RST"; P $Rule }
    function Refuse($why) {
        P ''
        P "  $RED$BLD$CRS Project Leo cannot start without this permission.$RST"
        P "  ${TXT}$why$RST"
        P "  ${MUT}Run Start-Leo.bat again - this screen comes back - type Y and click YES.$RST"
        P "  ${MUT}(On a work or school PC you may need an administrator to allow it.)$RST"
        P ''
        exit 3
    }

    P ''
    P $Rule
    P ("  $GLD$BLD" + ('Windows Firewall  ' + $DOT + '  required permission') + $RST)
    P $Rule

    if ($prev -and ($prev.ToLower() -ne $exe.ToLower())) {
        Title 'Why is this showing again?'
        P "  ${GLD}Project Leo was moved to a new folder.$RST"
        P "  ${TXT}Windows Firewall permission belongs to the exact folder, so the permission$RST"
        P "  ${TXT}you gave before does not cover the new location. Please allow it once more.$RST"
        P "  ${MUT}Old location  $RST${TXT}$prev$RST"
        P "  ${MUT}New location  $RST${TXT}$exe$RST"
        P "  ${MUT}(You only see this again if you move Leo. The old rule is harmless.)$RST"
    }
    elseif ($prev) {
        Title 'Why is this showing again?'
        P "  ${GLD}The permission you gave before is no longer in Windows Firewall.$RST"
        P "  ${TXT}Please allow it once more. Common reasons it can disappear:$RST"
        P ''
        P "  $AMB$DOT$RST ${TXT}It was deleted by hand (Windows Firewall > Inbound rules).$RST"
        P "  $AMB$DOT$RST ${TXT}Firewall settings were reset (Restore default policies).$RST"
        P "  $AMB$DOT$RST ${TXT}Windows was reset, repaired, restored or upgraded.$RST"
        P "  $AMB$DOT$RST ${TXT}An antivirus / security suite cleaned or replaced its rules.$RST"
        P "  $AMB$DOT$RST ${TXT}A cleaner or optimizer tool removed unused firewall rules.$RST"
        P "  $AMB$DOT$RST ${TXT}A work / school policy (administrator) rewrote the rules.$RST"
        P "  $AMB$DOT$RST ${TXT}A VPN or network tool reset the firewall when it was installed.$RST"
        P "  $AMB$DOT$RST ${TXT}The rule was removed by another user account on this PC.$RST"
        P ''
        P "  ${MUT}Nothing is wrong with Leo itself. Allowing it again fixes it.$RST"
    }

    Title 'What is this?'
    P "  ${TXT}Windows Firewall stops other devices from opening programs on this PC.$RST"
    P "  ${TXT}Project Leo shares your files with phones, tablets and other PCs (Wi-Fi,$RST"
    P "  ${TXT}LAN cable, hotspot), so it needs this one permission.$RST"
    P "  ${GLD}Without it Leo cannot work, so it will not start.$RST"

    Title 'Is it safe?'
    P "  $GRN$CHK$RST ${TXT}Only Leo's own Python is allowed - not other programs.$RST"
    P "  $GRN$CHK$RST ${TXT}Only devices on the same network can reach Leo, and they need your login.$RST"
    P "  $GRN$CHK$RST ${TXT}It does nothing while Leo is closed.$RST"
    P "  ${GLD}!$RST ${TXT}On public Wi-Fi (cafe, hotel) use a strong password, or close Leo.$RST"

    P ''
    P "  ${MUT}Rule     $RST${TXT}$name$RST  ${MUT}(remove anytime: Windows Firewall > Inbound rules)$RST"
    P "  ${MUT}Program  $RST${TXT}$exe$RST"

    P ''
    P "  ${TXT}${BLD}Next:$RST ${TXT}type ${GRN}${BLD}Y$RST${TXT}, then click ${GRN}${BLD}YES$RST${TXT} in the Windows window that appears.$RST"
    P "  ${MUT}(If you do not see it, look for a flashing icon on the taskbar.)$RST"
    P ''

    function Read-Letter([string]$Keys) {
        $buf = ''
        while ($true) {
            $k = $null
            try { $k = [Console]::ReadKey($true) } catch { return (Read-Host).Trim() }
            if ($k.Key -eq 'Enter') { if ($buf -ne '') { Write-Host ''; return $buf } }
            elseif ($k.Key -eq 'Backspace') { if ($buf -ne '') { $buf = ''; Write-Host -NoNewline "`b `b" } }
            elseif ([int]$k.KeyChar -ge 32) {
                $ch = $k.KeyChar.ToString().ToLower()
                if ($Keys.Contains($ch)) {
                    if ($buf -ne '') { Write-Host -NoNewline "`b `b" }
                    $buf = $ch; Write-Host -NoNewline $ch.ToUpper()
                }
            }
        }
    }

    $asked = $true
    while ($true) {
        Write-Host -NoNewline "  ${AMB}${BLD}Allow Leo through the firewall? (Y = yes, allow   N = no, exit)$RST ${MUT}$ARR$RST "
        $ans = (Read-Letter 'yn').ToLower()
        if ($ans -eq 'y' -or $ans -eq 'yes') { break }
        if ($ans -eq 'n' -or $ans -eq 'no') { Refuse 'You chose not to allow it.' }
        P "  ${RED}Please type Y (yes) or N (no), then press Enter.$RST"
    }

    P ''
    P "  ${MUT}Waiting for Windows permission...$RST"

    $add = "netsh advfirewall firewall add rule name=`"$name`" dir=in action=allow program=`"$exe`" enable=yes profile=any"

    $q = $exe.Replace("'", "''")
    $unblock = "`$ErrorActionPreference='SilentlyContinue'; Get-NetFirewallApplicationFilter | Where-Object { `$_.Program -ieq '$q' } | Get-NetFirewallRule | Where-Object { `$_.Action -eq 'Block' -and `$_.Direction -eq 'Inbound' } | Remove-NetFirewallRule; "
    $enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($unblock + $add))

    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    try {
        if ($isAdmin) {
            powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand $enc | Out-Null
        }
        else {
            $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -PassThru `
                -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc
        }
    }
    catch {
        Refuse 'Windows permission was not given.'
    }

    if (Rule-Exists) {
        Save-Marker
        P "  $GRN$BLD$CHK Firewall: Leo is allowed.$RST"
        P ''
        exit 0
    }
    Refuse 'The firewall rule could not be added.'
}
catch {
    if (-not $asked) {
        Write-Host ''
        Write-Host "  Could not check the Windows Firewall ($($_.Exception.Message)). Continuing." -ForegroundColor Yellow
        Write-Host ''
        exit 0
    }
    Write-Host "  Firewall step failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 3
}