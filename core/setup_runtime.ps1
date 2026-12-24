param([switch]$LaunchServer)
$ErrorActionPreference = 'Stop'

function Get-InstallationMutexNames([string]$Project) {
    if (-not ('LeoInstallationId' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class LeoInstallationId {
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string path, uint access, uint share,
        IntPtr security, uint mode, uint flags, IntPtr template);
    [StructLayout(LayoutKind.Sequential)]
    struct FileId { public ulong Volume, Low, High; }
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind,
        out FileId id, uint size);
    [StructLayout(LayoutKind.Sequential)]
    struct LegacyId {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out LegacyId id);
    public static string[] Read(string path) {
        using (var h = CreateFile(path, 0x80, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (h.IsInvalid) throw new Win32Exception();
            LegacyId old;
            if (!GetFileInformationByHandle(h, out old)) throw new Win32Exception();
            ulong oldIndex = ((ulong)old.IndexHigh << 32) | old.IndexLow;
            string prefix = @"Global\ProjectLeoCache-";
            string legacy = prefix + old.Volume.ToString("x") + "-" + oldIndex.ToString("x");
            FileId id;
            if (!GetFileInformationByHandleEx(h, 18, out id, 24)) {
                int error = Marshal.GetLastWin32Error();
                if (error != 1 && error != 50 && error != 87 && error != 120)
                    throw new Win32Exception(error);
                id.Volume = old.Volume;
                id.Low = oldIndex;
                id.High = 0;
            }
            if ((id.High | id.Low) == 0) throw new InvalidOperationException("Missing directory ID");
            string current = prefix + id.Volume.ToString("x") + "-" +
                (id.High == 0 ? id.Low.ToString("x") : id.High.ToString("x") + id.Low.ToString("x16"));
            return new string[] { current, legacy };
        }
    }
}
"@
    }
    return [LeoInstallationId]::Read($Project)
}

function Invoke-LeoRuntimeSetup {
    $PyFloor = '3.14.10'
    $PyVer = $PyFloor
    $PillowMajor = 12
    $PillowSpec = 'Pillow>=12,<13'
    $FfmpegMin = 5
    $LeoVersion = '3.0'

    $Core = $PSScriptRoot
    $RT = Join-Path $Core 'runtime'
    $PyDir = Join-Path $RT 'python'
    $FfDir = Join-Path $RT 'ffmpeg'
    $FfExe = Join-Path $FfDir 'ffmpeg.exe'
    $FpExe = Join-Path $FfDir 'ffprobe.exe'
    $Cache = Join-Path (Split-Path $Core -Parent) 'cache'
    $Tmp = Join-Path $Cache 'tmp'
    $Ready = Join-Path $RT 'ready.txt'
    $PyExe = Join-Path $PyDir 'python.exe'
    $PyManifest = Join-Path $RT 'python.files.txt'
    $ChkPy = Join-Path $Tmp 'check.py'
    $FfMark = Join-Path $FfDir 'source.txt'
    $ffSize = 115
    try {
        $mv = [regex]::Match([IO.File]::ReadAllText((Join-Path $Core 'server.py')), '(?m)^LEO_VERSION\s*=\s*["'']([0-9][0-9.]*)["'']')
        if ($mv.Success) { $LeoVersion = $mv.Groups[1].Value }
    }
    catch {}

    try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocol]::Tls12 } catch {}

    $a = $env:PROCESSOR_ARCHITECTURE
    if ($env:PROCESSOR_ARCHITEW6432) { $a = $env:PROCESSOR_ARCHITEW6432 }
    switch ($a.ToUpper()) {
        'AMD64' { $kind = 'amd64'; $plat = 'win_amd64'; $bits = '64-bit'; $pySize = 12 }
        'ARM64' { $kind = 'arm64'; $plat = 'win_arm64'; $bits = '64-bit ARM'; $pySize = 11 }
        'X86' { $kind = 'win32'; $plat = 'win32'; $bits = '32-bit'; $pySize = 11 }
        default { Write-Host "  Unsupported processor type: $a"; return }
    }
    $FfSupported = ($kind -ne 'win32')
    $pyTag = 'cp' + (($PyVer.Split('.')[0..1]) -join '')
    $PilRx = 'href="([^"#]+/(pillow-(' + $PillowMajor + '\.\d+\.\d+)-' + $pyTag + '-' + $pyTag + '-' + $plat + '\.whl))#sha256=([0-9a-fA-F]{64})"'
    $PipRx = 'href="([^"#]+/(pip-(\d+\.\d+(?:\.\d+)?)-py3-none-any\.whl))#sha256=([0-9a-fA-F]{64})"'

    function New-Res { @{ ok = $false; ver = ''; skip = $false; why = (New-Object System.Collections.Generic.List[string]) } }

    function Get-PthFile { Get-ChildItem -Path $PyDir -Filter 'python*._pth' -ErrorAction SilentlyContinue | Select-Object -First 1 }

    function Test-Pth {
        $p = Get-PthFile
        if (-not $p) { return $false }
        $t = @(Get-Content -LiteralPath $p.FullName | ForEach-Object { "$_".Trim() })
        return (($t -contains '..\..') -and ($t -contains 'import site'))
    }

    function Set-Pth {
        $p = Get-PthFile
        if (-not $p) { return $false }
        $keep = @()
        foreach ($line in (Get-Content -LiteralPath $p.FullName)) {
            if ($line -match '^\s*#?\s*import\s+site') { continue }
            if ($line.Trim() -eq '..\..' -or $line.Trim() -eq '..\..\core') { continue }
            $keep += $line
        }
        $keep += '..\..'
        $keep += 'import site'
        [IO.File]::WriteAllLines($p.FullName, $keep, (New-Object Text.UTF8Encoding $false))
        return $true
    }

    function Save-PyManifest {
        $lines = @()
        foreach ($f in (Get-ChildItem -LiteralPath $PyDir -File -ErrorAction SilentlyContinue)) { $lines += ($f.Name + '|' + $f.Length) }
        Set-Content -LiteralPath $PyManifest -Value $lines -Encoding ASCII
    }

    function Test-Python {
        $ErrorActionPreference = 'Continue'
        $res = New-Res
        if (-not (Test-Path -LiteralPath $PyExe)) { $res.why.Add('python.exe is missing'); return $res }
        if (-not (Get-PthFile)) { $res.why.Add('python._pth is missing') }
        if (Test-Path -LiteralPath $PyManifest) {
            foreach ($ln in @(Get-Content -LiteralPath $PyManifest)) {
                $p = "$ln" -split '\|'
                if ($p.Count -lt 2 -or $p[0] -eq '') { continue }
                $f = Join-Path $PyDir $p[0]
                if (-not (Test-Path -LiteralPath $f)) { $res.why.Add($p[0] + ' is missing'); continue }
                if ($p[0] -notlike '*._pth') {
                    if ((Get-Item -LiteralPath $f).Length -ne [int64]$p[1]) { $res.why.Add($p[0] + ' is damaged') }
                }
            }
        }
        if ($res.why.Count -eq 0) {
            $o = ''
            try { $o = (& $PyExe --version 2>&1 | Out-String).Trim() } catch {}
            if ($o -match 'Python (\d+\.\d+\.\d+)') {
                $res.ver = $Matches[1]
                $okv = $false
                try { $okv = ([version]$res.ver -ge [version]$PyFloor) -and ($res.ver.Split('.')[0] + '.' + $res.ver.Split('.')[1] -eq ($PyFloor.Split('.')[0] + '.' + $PyFloor.Split('.')[1])) } catch {}
                if (-not $okv) { $res.why.Add('version ' + $res.ver + ' found, Leo needs ' + $PyFloor + ' or newer 3.14.x') }
            }
            else {
                $res.why.Add('python.exe does not start')
            }
        }
        if ($res.why.Count -eq 0) {
            if (-not (Test-Pth)) { [void](Set-Pth) }
            if (-not (Test-Path -LiteralPath $PyManifest)) { Save-PyManifest }
        }
        $res.ok = ($res.why.Count -eq 0)
        return $res
    }

    $ChkCode = @'
import os
import importlib.metadata as md

def dist_check(name, tag):
    try:
        d = md.distribution(name)
    except Exception:
        print('NODIST|%s' % tag)
        return
    print('VER|%s|%s' % (tag, d.version))
    files = d.files
    if not files:
        print('NORECORD|%s' % tag)
        return
    bad = 0
    for f in files:
        s = str(f).replace('\\', '/')
        if s.endswith('.pyc') or '__pycache__' in s or s.startswith('..'):
            continue
        try:
            if not os.path.exists(str(d.locate_file(f))):
                bad += 1
                if bad <= 6:
                    print('MISS|%s|%s' % (tag, s))
        except Exception:
            pass
    if bad > 6:
        print('MORE|%s|%d' % (tag, bad - 6))

dist_check('pip', 'pip')
dist_check('pillow', 'pillow')
for mod, tag in (('ssl', 'python'), ('pip._internal.cli.main', 'pip'), ('PIL.Image', 'pillow'), ('PIL._imaging', 'pillow')):
    try:
        __import__(mod)
    except Exception as e:
        print('IMPORT|%s|%s|%s' % (tag, mod, str(e).replace('|', '/')[:70]))
'@

    $script:ChkShow = $false
    $script:CheckLabel = 'Checking runtime'
    function Invoke-ChkPy {
        $of = Join-Path $Tmp 'check.out'; $ef = Join-Path $Tmp 'check.err'
        $lines = @()
        try {
            $p = Start-Process -FilePath $PyExe -ArgumentList "`"$ChkPy`"" -NoNewWindow -PassThru -RedirectStandardOutput $of -RedirectStandardError $ef
            $null = $p.Handle
            $sw = [Diagnostics.Stopwatch]::StartNew()
            while (-not $p.HasExited) {
                Start-Sleep -Milliseconds 80
                if ($script:ChkShow) { Show-CheckBar (25 + [int](44 * (1 - [Math]::Exp(-$sw.Elapsed.TotalSeconds / 1.3)))) 'pip + Pillow' }
                if ($sw.Elapsed.TotalSeconds -gt 60) { try { $p.Kill() } catch {}; break }
            }
            if (Test-Path -LiteralPath $of) { $lines = @(Get-Content -LiteralPath $of | ForEach-Object { "$_" }) }
        }
        catch {}
        foreach ($f in $of, $ef) { try { Remove-Item -Force -LiteralPath $f -ErrorAction SilentlyContinue } catch {} }
        return $lines
    }

    function Test-Libs($State) {
        $ErrorActionPreference = 'Continue'
        try { New-Item -ItemType Directory -Force -Path $Tmp | Out-Null } catch {}
        try { [IO.File]::WriteAllText($ChkPy, $ChkCode, (New-Object Text.UTF8Encoding $false)) } catch {}
        $out = @()
        try { $out = @(Invoke-ChkPy) } catch {}
        $any = $false
        foreach ($ln in $out) {
            $p = $ln -split '\|'
            if ($p.Count -lt 2) { continue }
            $any = $true
            $tag = $p[1]
            $r = $State.py
            if ($tag -eq 'pip') { $r = $State.pip } elseif ($tag -eq 'pillow') { $r = $State.pil }
            switch ($p[0]) {
                'VER' { $r.ver = $p[2] }
                'NODIST' { $r.why.Add('not installed') }
                'NORECORD' { $r.why.Add('install record is missing') }
                'MISS' { $r.why.Add($p[2] + ' is missing') }
                'MORE' { $r.why.Add('... and ' + $p[2] + ' more files missing') }
                'IMPORT' { $r.why.Add($p[2] + ' cannot be loaded (' + $p[3] + ')') }
            }
        }
        if (-not $any) {
            $State.pip.why.Add('could not be checked')
            $State.pil.why.Add('could not be checked')
        }
        if ($State.pil.ver -and $State.pil.why.Count -eq 0) {
            $maj = 0
            [void][int]::TryParse($State.pil.ver.Split('.')[0], [ref]$maj)
            if ($maj -ne $PillowMajor) { $State.pil.why.Add('version ' + $State.pil.ver + ' found, Leo needs ' + $PillowMajor + '.x') }
        }
        $State.pip.ok = ($State.pip.why.Count -eq 0 -and $State.pip.ver -ne '')
        $State.pil.ok = ($State.pil.why.Count -eq 0 -and $State.pil.ver -ne '')
        if ($State.py.why.Count -gt 0) { $State.py.ok = $false }
    }

    $LeoUrl = 'https://github.com/subratamalakar/Project-Leo/releases/latest'
    $TgUrl = 'https://t.me/ProjectLeoCommunity'

    function Test-LeoFiles {
        $miss = New-Object System.Collections.Generic.List[string]
        $need = @('server.py', 'leo_auth.py', 'tags.py', 'qr.py', 'index.html', 'login.html', 'app.js', 'app.css', 'viewer.css', 'viewer.js',
            'firewall_rule.ps1', 'setup_runtime.ps1',
            'assets\icons\bootstrap-icons.min.css', 'assets\fonts\fonts.css',
            'assets\logos\project-leo.svg', 'assets\logos\favicon.ico', 'assets\logos\leo-180.png',
            'assets\logos\leo-192.png', 'assets\logos\leo-512.png',
            'assets\pdfjs\pdf.min.js', 'assets\pdfjs\pdf.worker.min.js')
        foreach ($n in $need) {
            $f = Join-Path $Core $n
            if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { $miss.Add('core\' + $n) }
            elseif ((Get-Item -LiteralPath $f).Length -eq 0) { $miss.Add('core\' + $n + '  (empty)') }
        }
        if (-not (Test-Path -LiteralPath (Join-Path (Split-Path $Core -Parent) 'Start-Leo.bat') -PathType Leaf)) { $miss.Add('Start-Leo.bat') }
        foreach ($css in 'assets\icons\bootstrap-icons.min.css', 'assets\fonts\fonts.css') {
            $cf = Join-Path $Core $css
            if (-not (Test-Path -LiteralPath $cf -PathType Leaf)) { continue }
            $txt = ''
            try { $txt = [IO.File]::ReadAllText($cf) } catch {}
            foreach ($m in [regex]::Matches($txt, 'url\(\s*["'']?([^)"''#?]+)')) {
                $u = $m.Groups[1].Value.Trim()
                if ($u -eq '' -or $u -match '^(data:|https?:|//)') { continue }
                try {
                    if ($u.StartsWith('/')) { $full = [IO.Path]::GetFullPath((Join-Path $Core ($u.TrimStart('/') -replace '/', '\'))) }
                    else { $full = [IO.Path]::GetFullPath((Join-Path (Split-Path $cf) ($u -replace '/', '\'))) }
                }
                catch { continue }
                if (Test-Path -LiteralPath $full -PathType Leaf) { continue }
                $rel = $full
                if ($full.StartsWith($Core, [StringComparison]::OrdinalIgnoreCase)) { $rel = 'core' + $full.Substring($Core.Length) }
                if (-not $miss.Contains($rel)) { $miss.Add($rel) }
            }
        }
        return $miss.ToArray()
    }

    function Get-FfSource([string]$All, [string]$V) {
        if ($All -match 'gyan\.dev') { return 'gyan' }
        if ($All -match '--prefix=/ffbuild/prefix' -and $V -match '^[nN][-\d]') { return 'btbn' }
        return ''
    }

    function Get-FfNum([string]$V) {
        if ($V -match '^[nN]?(\d+(?:\.\d+){1,3})') { try { return [version]$Matches[1] } catch {} }
        return [version]'0.0'
    }

    function Read-FfInfo([string]$Exe, [string]$Tool = 'ffmpeg') {
        $ErrorActionPreference = 'Continue'
        $r = @{ ok = $false; ver = ''; src = ''; num = [version]'0.0'; why = '' }
        $all = ''
        try { $all = (& $Exe -version 2>&1 | Select-Object -First 12 | Out-String) } catch {}
        $first = ($all -split "`n" | Select-Object -First 1).Trim()
        if ($first -match ('^' + $Tool + ' version (\S+)')) {
            $v = $Matches[1]
            $src = Get-FfSource $all $v
            if (-not $src) { $r.why = 'this ffmpeg is not an official gyan.dev or BtbN build'; return $r }
            $r.src = $src
            $r.num = Get-FfNum $v
            if ($r.num.Major -gt 0 -and $r.num.Major -lt $FfmpegMin) { $r.why = 'version ' + $v + ' is too old (Leo needs ' + $FfmpegMin + ' or newer)'; return $r }
            $label = ''
            if ($src -eq 'gyan') { $label = ' (gyan.dev build)' } else { $label = ' (BtbN build)' }
            if ($r.num.Major -gt 0) { $r.ver = $r.num.ToString() + $label } else { $r.ver = 'dev build' + $label }
            $r.ok = $true
        }
        else {
            $r.why = $Tool + '.exe does not start (damaged)'
        }
        return $r
    }

    function Test-Ffmpeg {
        $ErrorActionPreference = 'Continue'
        $res = New-Res
        $res.state = 'none'; $res.src = ''; $res.num = [version]'0.0'
        if (-not $FfSupported) { $res.ok = $true; $res.state = 'na'; $res.ver = 'not needed'; return $res }
        if (-not (Test-Path -LiteralPath $FfDir)) { return $res }
        $files = @(Get-ChildItem -LiteralPath $FfDir -Force -ErrorAction SilentlyContinue)
        if ($files.Count -eq 0) { try { Remove-Item -LiteralPath $FfDir -Force -ErrorAction SilentlyContinue } catch {}; return $res }
        if (@($files | Where-Object { $_.Name -in 'ffmpeg.exe', 'ffprobe.exe', 'source.txt' }).Count -eq 0) { return $res }
        $res.state = 'bad'
        if (-not (Test-Path -LiteralPath $FfExe)) { $res.why.Add('ffmpeg.exe is missing in core\runtime\ffmpeg'); return $res }
        $size = (Get-Item -LiteralPath $FfExe).Length
        if ($size -lt 1MB) { $res.why.Add('ffmpeg.exe is damaged (too small)'); return $res }
        if (-not (Test-Path -LiteralPath $FpExe)) { $res.why.Add('ffprobe.exe is missing in core\runtime\ffmpeg (Leo now uses ffmpeg + ffprobe)'); return $res }
        $fpSize = (Get-Item -LiteralPath $FpExe).Length
        if ($fpSize -lt 1MB) { $res.why.Add('ffprobe.exe is damaged (too small)'); return $res }
        $info = Read-FfInfo $FfExe
        if (-not $info.ok) { $res.why.Add($info.why); return $res }
        $fpi = Read-FfInfo $FpExe 'ffprobe'
        if (-not $fpi.ok) { $res.why.Add('ffprobe: ' + $fpi.why); return $res }
        if ($fpi.src -ne $info.src -or $fpi.num -ne $info.num) { $res.why.Add('ffmpeg.exe and ffprobe.exe are from different builds'); return $res }
        $mk = ''
        if (Test-Path -LiteralPath $FfMark) { try { $mk = [string](@(Get-Content -LiteralPath $FfMark -ErrorAction Stop)[0]) } catch {} }
        $mp = $mk -split '\|'
        if ($mp.Count -ge 2 -and $mp[1] -ne [string]$size) { $res.why.Add('ffmpeg.exe was changed after Leo installed it'); return $res }
        if ($mp.Count -ge 3 -and $mp[2] -ne [string]$fpSize) { $res.why.Add('ffprobe.exe was changed after Leo installed it'); return $res }
        if ($mp.Count -lt 3 -or $mp[0] -ne $info.src) { Write-FfMark $FfMark $info.src $size $fpSize }
        $res.ok = $true; $res.state = 'ok'; $res.ver = $info.ver; $res.src = $info.src; $res.num = $info.num
        return $res
    }

    function Write-FfMark([string]$Path, [string]$Src, [int64]$Size, [int64]$FpSize) {
        try { Set-Content -LiteralPath $Path -Value ($Src + '|' + $Size + '|' + $FpSize) -Encoding ASCII } catch {}
    }

    function Remove-BadFfmpeg($Res) {
        P ''
        P ("  $RED$CRS ffmpeg:$RST $TXT" + $Res.why[0] + "$RST")
        if ($Res.why[0] -like 'ffprobe.exe is missing*') { P "  ${MUT}Leo now needs ffprobe next to ffmpeg. Replacing core\runtime\ffmpeg with a complete official build ...$RST" }
        else { P "  ${MUT}Leo accepts only official gyan.dev and BtbN builds (ffmpeg + ffprobe). Replacing Leo's ffmpeg files (anything else in that folder is kept) ...$RST" }
        try { Remove-FfOwned }
        catch { P "  ${RED}Could not remove them: $($_.Exception.Message)$RST"; P "  ${MUT}Close anything that uses ffmpeg and delete ffmpeg.exe / ffprobe.exe by hand.$RST" }
    }

    function Get-RuntimeState([bool]$Show = $false) {
        $script:ChkShow = $Show
        if ($Show) { Show-CheckBar 3 'Python' }
        $st = @{ py = (Test-Python); pip = (New-Res); pil = (New-Res); ff = $null }
        if ($Show) { Show-CheckBar 25 'pip + Pillow' }
        if ($st.py.ok) { Test-Libs $st }
        if (-not $st.py.ok) { $st.pip.skip = $true; $st.pil.skip = $true }
        if ($Show) { Show-CheckBar 72 'ffmpeg' }
        $st.ff = Test-Ffmpeg
        if ($Show) { Show-CheckBar 100 'done' }
        $script:ChkShow = $false
        return $st
    }

    function Write-Ready($St) {
        $ffv = $St.ff.ver
        if ($St.ff.state -eq 'none') { $ffv = 'not installed' }
        Set-Content -Path $Ready -Value ('python ' + $St.py.ver + ' (' + $kind + '); pip ' + $St.pip.ver + '; pillow ' + $St.pil.ver + '; ffmpeg ' + $ffv) -Encoding ASCII
    }

    $VT = $false
    try {
        $code = @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n);
[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m);
[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);
'@
        Add-Type -Namespace LeoSetup -Name Con -MemberDefinition $code
        $h = [LeoSetup.Con]::GetStdHandle(-11)
        $m = [uint32]0
        if ([LeoSetup.Con]::GetConsoleMode($h, [ref]$m)) {
            if ([LeoSetup.Con]::SetConsoleMode($h, [uint32]($m -bor 4))) { $VT = $true }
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

    $DIA = [string][char]0x25C6
    $CHK = [string][char]0x2713
    $CRS = [string][char]0x2717
    $DOT = [string][char]0x00B7
    $ARR = [string][char]0x203A
    $DWN = [string][char]0x2193
    $HR = [string][char]0x2500
    $RAR = [string][char]0x2192

    try { $W = [Math]::Max(20, [Math]::Min(75, $Host.UI.RawUI.WindowSize.Width - 4)) } catch { $W = 70 }
    $Rule = "  $LNE" + ($HR * $W) + $RST

    function Split-Long([string]$tok, [int]$room, [int]$width) {
        $out = New-Object System.Collections.Generic.List[string]
        $cur = ''; $n = 0
        foreach ($m in [regex]::Matches($tok, "$ESC\[[0-9;]*m|.")) {
            if ($m.Value.Length -gt 1) { $cur += $m.Value; continue }
            if ($n -ge $room) { $out.Add($cur); $cur = ''; $n = 0; $room = $width }
            $cur += $m.Value; $n++
        }
        $out.Add($cur)
        return , $out.ToArray()
    }

    function P($s = '') {
        $w = 99
        try { $w = [Math]::Max(20, [Console]::WindowWidth - 1) } catch {}
        foreach ($line in ("$s" -split "`r?`n")) {
            $vis = [regex]::Replace($line, "$ESC\[[0-9;]*m", '')
            if ($vis.Length -le $w -or $vis -match '[\u2500-\u257F\u2580-\u259F]') { Write-Host $line; continue }
            $lead = $vis.Length - $vis.TrimStart(' ').Length
            $extra = 0
            if ($vis.TrimStart(' ').StartsWith([string][char]0x25C6)) { $extra = 3 }
            $hang = [Math]::Min($lead + $extra, [int]($w / 3))
            $pad = ' ' * $hang
            $lines = New-Object System.Collections.Generic.List[string]
            $cur = ''; $curw = 0; $pend = ''
            foreach ($t in [regex]::Split($line, '( +)')) {
                if ($t -eq '') { continue }
                if ($t.Trim(' ') -eq '') {
                    if ($curw -eq 0 -and $lines.Count -eq 0) { $cur += $t; $curw += $t.Length } else { $pend = $t }
                    continue
                }
                $tw = [regex]::Replace($t, "$ESC\[[0-9;]*m", '').Length
                $gap = 0
                if ($curw -gt 0) { $gap = $pend.Length }
                if ($curw + $gap + $tw -le $w) {
                    if ($curw -gt 0) { $cur += $pend }
                    $cur += $t; $curw += $gap + $tw
                }
                else {
                    $base = $lead
                    if ($lines.Count -gt 0) { $base = $hang }
                    if ($curw -gt $base) { $lines.Add($cur); $cur = $pad; $curw = $hang }
                    if ($curw + $tw -le $w) {
                        $cur += $t; $curw += $tw
                    }
                    else {
                        $k = 0
                        foreach ($pc in (Split-Long $t ($w - $curw) ($w - $hang))) {
                            if ($k -gt 0) { $lines.Add($cur); $cur = $pad; $curw = $hang }
                            $cur += $pc; $curw += [regex]::Replace($pc, "$ESC\[[0-9;]*m", '').Length; $k++
                        }
                    }
                }
                $pend = ''
            }
            $lines.Add($cur)
            foreach ($l in $lines) { Write-Host $l }
        }
    }
    function Row($label, $value) { P ("  $AMB$DIA$RST  $MUT" + $label.PadRight(13) + "$RST$value") }
    function Sub($label, $value) { P ("     $MUT" + $label.PadRight(13) + "$RST$TXT$value$RST") }
    function Title($t) { P ''; P "  $AMB$BLD$t$RST"; P $Rule }

    $BAR_ON = [string][char]0x2588
    $BAR_OFF = [string][char]0x2591

    function Show-CheckBar([int]$Pct, [string]$What) {
        $cw = 100
        try { $cw = [Console]::WindowWidth - 1 } catch {}
        $Pct = [Math]::Max(0, [Math]::Min(100, $Pct))
        $barW = [Math]::Max(8, [Math]::Min(24, $cw - 50))
        $fill = [int][Math]::Floor($Pct / 100 * $barW)
        $lab = $script:CheckLabel
        $pcs = ('{0,3}%' -f $Pct)
        $tail = "  $What"
        $plain = "  $lab [" + ($BAR_ON * $fill) + ($BAR_OFF * ($barW - $fill)) + "] $pcs"
        if (($plain.Length + $tail.Length) -ge $cw) { $tail = '' }
        $line = "  $AMB$lab$RST $MUT[$RST$AMB" + ($BAR_ON * $fill) + "$RST$MUT" + ($BAR_OFF * ($barW - $fill)) + "]$RST $TXT$pcs$RST$MUT$tail$RST"
        $plain += $tail
        $pad = ''
        if ($plain.Length -lt $cw) { $pad = ' ' * ($cw - $plain.Length) }
        Write-Host -NoNewline ("`r" + $line + $pad)
    }
    function Clear-CheckLine {
        $cw = 100
        try { $cw = [Console]::WindowWidth - 1 } catch {}
        Write-Host -NoNewline ("`r" + (' ' * $cw) + "`r")
    }

    $script:NetOkAt = 0
    function Test-Internet {
        if ($script:NetOkAt -and ([Environment]::TickCount - $script:NetOkAt) -lt 60000 -and ([Environment]::TickCount - $script:NetOkAt) -ge 0) { return $true }
        try { if (-not [Net.NetworkInformation.NetworkInterface]::GetIsNetworkAvailable()) { return $false } } catch {}
        $cl = @(); $ar = @()
        foreach ($h in 'www.python.org', 'pypi.org') {
            try { $c = New-Object Net.Sockets.TcpClient; $cl += $c; $ar += $c.BeginConnect($h, 443, $null, $null) } catch {}
        }
        $ok = $false
        $sw = [Diagnostics.Stopwatch]::StartNew()
        while ($sw.ElapsedMilliseconds -lt 2500) {
            $done = 0
            for ($i = 0; $i -lt $cl.Count; $i++) {
                if ($cl[$i].Connected) { $ok = $true; break }
                if ($ar[$i].IsCompleted) { $done++ }
            }
            if ($ok -or $done -ge $cl.Count) { break }
            Start-Sleep -Milliseconds 40
        }
        foreach ($c in $cl) { try { $c.Close() } catch {} }
        if ($ok) { $script:NetOkAt = [Environment]::TickCount }
        return $ok
    }

    function Format-Eta([double]$sec) {
        if ($sec -lt 0 -or $sec -gt 86400) { return '--' }
        $s = [int][Math]::Ceiling($sec)
        if ($s -ge 60) { return ('{0}m {1:00}s' -f [int][Math]::Floor($s / 60), ($s % 60)) }
        return "${s}s"
    }

    function Show-Bar([string]$Label, [int64]$Got, [int64]$Total, [double]$Secs, [bool]$Final = $false, [int64]$Base = 0) {
        $cw = 100
        try { $cw = [Console]::WindowWidth - 1 } catch {}
        $mbGot = $Got / 1MB
        $sp = 0.0
        if ($Secs -gt 0.2) { $sp = (($Got - $Base) / 1MB) / $Secs }
        $lab = $Label
        if ($lab.Length -gt 14) { $lab = $lab.Substring(0, 14) }
        $lab = $lab.PadRight(14)
        if ($Total -gt 0) {
            $pc = [Math]::Min(1.0, $Got / $Total)
            $mbTot = $Total / 1MB
            $barW = [Math]::Max(8, [Math]::Min(24, $cw - 58))
            $fill = [int][Math]::Floor($pc * $barW)
            $pcs = ('{0,3}%' -f [int][Math]::Floor($pc * 100))
            $szs = ('{0:0.0}/{1:0.0} MB' -f $mbGot, $mbTot)
            $sps = ('{0:0.0} MB/s' -f $sp)
            $eta = '--'
            if ($sp -gt 0.01) { $eta = Format-Eta (($mbTot - $mbGot) / $sp) }
            $plain = "  $lab [" + ($BAR_ON * $fill) + ($BAR_OFF * ($barW - $fill)) + "] $pcs  $szs"
            $tail = "  $sps  $eta"
            $showTail = (($plain.Length + $tail.Length) -lt $cw) -and (-not $Final)
            if ($Final) { $tail = "  $sps" ; $showTail = (($plain.Length + $tail.Length) -lt $cw) }
            $line = "  $AMB$lab$RST $MUT[$RST$AMB" + ($BAR_ON * $fill) + "$RST$MUT" + ($BAR_OFF * ($barW - $fill)) + "]$RST $TXT$pcs$RST  $MUT$szs$RST"
            if ($showTail) { $line += "$MUT$tail$RST"; $plain += $tail }
        }
        else {
            $szs = ('{0:0.0} MB' -f $mbGot)
            $sps = ('{0:0.0} MB/s' -f $sp)
            $plain = "  $lab $szs  $sps"
            $line = "  $AMB$lab$RST $TXT$szs$RST  $MUT$sps$RST"
        }
        $mark = ''
        if ($script:DlKeys) {
            if ($script:DlBuf) { $mark = '>' + $script:DlBuf.ToUpper() }
            elseif ($script:StickSrc) { $mark = 'sticking' }
        }
        if ($mark -and (($plain.Length + $mark.Length + 2) -lt $cw)) { $line += "  $AMB$mark$RST"; $plain += '  ' + $mark }
        $pad = ''
        if ($plain.Length -lt $cw) { $pad = ' ' * ($cw - $plain.Length) }
        Write-Host -NoNewline ("`r" + $line + $pad)
    }

    $script:DlKeys = $false
    $script:DlBuf = ''
    $script:DlAction = ''
    $script:StickSrc = $false
    $script:DlSkipOk = $true
    function Poll-DlKey {
        if (-not $script:DlKeys) { return }
        try {
            while ([Console]::KeyAvailable) {
                $k = [Console]::ReadKey($true)
                if ($k.Key -eq 'Enter') {
                    $c = $script:DlBuf; $script:DlBuf = ''
                    if ($c -eq 's' -and $script:DlSkipOk) { $script:DlAction = 'skip'; throw 'USER-SKIP' }
                    elseif ($c -eq 'c') { $script:DlAction = 'change'; throw 'USER-CHANGE' }
                    elseif ($c -eq 'k') { $script:StickSrc = $true }
                }
                elseif ($k.Key -eq 'Backspace') { $script:DlBuf = '' }
                elseif ([int]$k.KeyChar -ge 32) {
                    $ch = $k.KeyChar.ToString().ToLower()
                    if (($ch -eq 's' -and $script:DlSkipOk) -or $ch -eq 'c' -or $ch -eq 'k') { $script:DlBuf = $ch }
                }
            }
        }
        catch [System.InvalidOperationException] {}
    }

    $script:LastDlReason = ''
    $script:SrcFails = New-Object System.Collections.Generic.List[string]
    $script:Unavail = $null
    $script:RepairTries = 0

    function Add-SrcFail([string]$Name, [string]$Why) {
        if (-not $Why) { $Why = 'failed' }
        $script:SrcFails.Add($Name + '|' + $Why)
        P "  ${RED}$CRS Source failed:$RST ${TXT}${Name}$RST ${MUT}(${Why})$RST"
    }

    function Throw-Unavailable([string]$What) {
        $script:Unavail = @{ what = $What; fails = @($script:SrcFails.ToArray()) }
        throw ('UNAVAILABLE: ' + $What)
    }

    function Get-ShortReason([string]$m) {
        $m = ($m -replace '\s+', ' ').Trim()
        if ($m -match '\((\d{3})\)') { return ('HTTP ' + $Matches[1]) }
        if ($m -match 'timed out') { return 'timed out' }
        if ($m -match 'Unable to connect|could not be resolved|No such host|name resolution') { return 'cannot connect' }
        if ($m -match 'SSL|TLS|secure channel|trust relationship') { return 'secure connection (TLS) failed' }
        if ($m -match 'closed|reset|aborted|forcibly') { return 'connection closed' }
        if ($m.Length -gt 60) { $m = $m.Substring(0, 60) }
        return $m
    }

    function Invoke-DownloadOnce([string]$Url, [string]$Out, [string]$Label, [double]$MinSpeed = 0, [bool]$Resume = $false) {
        $offset = [int64]0
        if ($Resume -and (Test-Path -LiteralPath $Out)) { $offset = [int64](Get-Item -LiteralPath $Out).Length }
        $req = [Net.HttpWebRequest]::Create($Url)
        $req.UserAgent = 'ProjectLeo-Setup'
        $req.Timeout = 25000
        $req.ReadWriteTimeout = 30000
        $req.AllowAutoRedirect = $true
        if ($offset -gt 0) { $req.AddRange([int64]$offset) }
        $resp = $null
        try { $resp = $req.GetResponse() }
        catch { if (-not (Test-Internet)) { throw 'Internet connection lost' }; throw }
        $append = ($offset -gt 0 -and [int]$resp.StatusCode -eq 206)
        if (-not $append) { $offset = [int64]0 }
        $total = [int64]0
        if ($resp.ContentLength -gt 0) { $total = [int64]$resp.ContentLength + $offset }
        $in = $resp.GetResponseStream()
        if ($append) { $fs = New-Object IO.FileStream($Out, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::Read) }
        else { $fs = [IO.File]::Create($Out) }
        $got = $offset
        try {
            $buf = New-Object byte[] 262144
            $t0 = Get-Date
            $last = [DateTime]::MinValue
            while ($true) {
                $ar = $in.BeginRead($buf, 0, $buf.Length, $null, $null)
                $stall = [Diagnostics.Stopwatch]::StartNew()
                $lastChk = 0.0
                while (-not $ar.AsyncWaitHandle.WaitOne(400)) {
                    $down = $false
                    try { $down = -not [Net.NetworkInformation.NetworkInterface]::GetIsNetworkAvailable() } catch {}
                    if ($down) { throw 'Internet connection lost' }
                    $sec = $stall.Elapsed.TotalSeconds
                    if ($sec -ge 3 -and ($sec - $lastChk) -ge 2) {
                        $lastChk = $sec
                        if (-not (Test-Internet)) { throw 'Internet connection lost' }
                    }
                    if ($sec -ge 30) { throw 'Download stalled' }
                    Show-Bar $Label $got $total (((Get-Date) - $t0).TotalSeconds) $false $offset
                    Poll-DlKey
                }
                $n = $in.EndRead($ar)
                if ($n -le 0) { break }
                $fs.Write($buf, 0, $n)
                $got += $n
                $now = Get-Date
                $el = ($now - $t0).TotalSeconds
                if ($MinSpeed -gt 0 -and (-not $script:StickSrc) -and $el -gt 12 -and ((($got - $offset) / 1MB) / $el) -lt $MinSpeed) { throw 'Source too slow' }
                if (($now - $last).TotalMilliseconds -ge 150) {
                    $last = $now
                    Show-Bar $Label $got $total $el $false $offset
                    Poll-DlKey
                }
            }
            Show-Bar $Label $got $total (((Get-Date) - $t0).TotalSeconds) $true $offset
            Write-Host ''
        }
        catch {
            Write-Host ''
            throw
        }
        finally {
            try { $fs.Close() } catch {}
            try { $in.Close() } catch {}
            try { $resp.Close() } catch {}
        }
        if ($total -gt 0 -and $got -ne $total) { throw 'Download incomplete' }
    }

    function Get-FileBar([string]$Url, [string]$Out, [string]$Label, [double]$MinSpeed = 0) {
        $tries = 0
        $script:LastDlReason = ''
        if (Test-Path -LiteralPath $Out) { Remove-Item -Force -LiteralPath $Out -ErrorAction SilentlyContinue }
        while ($true) {
            $tries++
            try { Invoke-DownloadOnce $Url $Out $Label $MinSpeed ($tries -gt 1); return }
            catch {
                $msg = $_.Exception.Message
                $script:LastDlReason = Get-ShortReason $msg
                $fatal = ($msg -like '*Internet connection lost*') -or ($msg -like '*too slow*') -or ($msg -like 'USER-*') -or ($msg -match '\((401|403|404|410)\)') -or ($tries -ge 4)
                if ($msg -match '\(416\)') {
                    if (Test-Path -LiteralPath $Out) { Remove-Item -Force -LiteralPath $Out -ErrorAction SilentlyContinue }
                }
                if ((-not $fatal) -and (-not (Test-Internet))) { $fatal = $true; $script:LastDlReason = 'Internet connection lost' }
                if ($fatal) {
                    if (Test-Path -LiteralPath $Out) { Remove-Item -Force -LiteralPath $Out -ErrorAction SilentlyContinue }
                    throw ('Download failed (' + $script:LastDlReason + '): ' + $Url)
                }
                P "  ${MUT}Connection hiccup ($($script:LastDlReason)) - resuming...$RST"
            }
        }
    }

    function Get-FileCurl([string]$Url, [string]$Out, [string]$Label) {
        $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
        if (-not (Test-Path -LiteralPath $curl)) { throw 'curl.exe is not available on this PC' }
        if (Test-Path -LiteralPath $Out) { Remove-Item -Force -LiteralPath $Out -ErrorAction SilentlyContinue }
        $total = [int64]0
        try {
            foreach ($l in @(& $curl -sIL --max-time 20 -A 'ProjectLeo-Setup' $Url 2>$null)) {
                if ("$l" -match '^content-length:\s*(\d+)') { $total = [int64]$Matches[1] }
            }
        }
        catch {}
        $errf = Join-Path $Tmp 'curl.err'
        $argl = "-L -f -sS --connect-timeout 20 --retry 3 --retry-delay 2 --speed-time 30 --speed-limit 1000 -A ProjectLeo-Setup -o `"$Out`" `"$Url`""
        $p = Start-Process -FilePath $curl -ArgumentList $argl -NoNewWindow -PassThru -RedirectStandardError $errf
        $null = $p.Handle
        $t0 = Get-Date
        try {
            while (-not $p.HasExited) {
                Start-Sleep -Milliseconds 200
                $sz = [int64]0
                if (Test-Path -LiteralPath $Out) { $sz = [int64](Get-Item -LiteralPath $Out).Length }
                Show-Bar $Label $sz $total (((Get-Date) - $t0).TotalSeconds)
                Poll-DlKey
            }
            $p.WaitForExit()
            $sz = [int64]0
            if (Test-Path -LiteralPath $Out) { $sz = [int64](Get-Item -LiteralPath $Out).Length }
            Show-Bar $Label $sz $total (((Get-Date) - $t0).TotalSeconds) $true
            Write-Host ''
            if ($p.ExitCode -ne 0) {
                $why = ''
                try { $why = (Get-Content -LiteralPath $errf -ErrorAction Stop | Select-Object -First 1) } catch {}
                throw ('curl: ' + (Get-ShortReason "$why"))
            }
            if ($total -gt 0 -and $sz -ne $total) { throw 'curl: download incomplete' }
        }
        finally {
            try { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } } catch {}
            try { Remove-Item -Force -LiteralPath $errf -ErrorAction SilentlyContinue } catch {}
        }
    }

    function Step($n, $what, $src, $dest = '') {
        P ''
        P "  $GLD$BLD[$n/4]$RST $TXT$BLD$what$RST"
        P "        $MUT$DWN from $src$RST"
        if ($dest) { P "        $MUT$RAR to   $dest$RST" }
    }

    function Step-Ok($n, $what, $ver) {
        P ''
        P "  $GLD$BLD[$n/4]$RST $TXT$BLD$what$RST  $GRN$CHK OK$RST ${MUT}($ver)$RST"
    }

    function Invoke-Watched([string]$Exe, [string]$ArgLine, [switch]$Local) {
        $p = Start-Process -FilePath $Exe -ArgumentList $ArgLine -NoNewWindow -PassThru
        $null = $p.Handle
        $fails = 0; $tick = 0
        while (-not $p.HasExited) {
            Start-Sleep -Milliseconds 500
            $tick++
            if ((-not $Local) -and ($tick % 4 -eq 0)) {
                if (Test-Internet) { $fails = 0 } else { $fails++ }
                if ($fails -ge 2) {
                    try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}
                    throw 'Internet connection lost'
                }
            }
        }
        $p.WaitForExit()
        return $p.ExitCode
    }

    function Remove-OwnedItems([string]$Dir, [string[]]$Patterns) {
        if (-not (Test-Path -LiteralPath $Dir)) { return }
        foreach ($it in @(Get-ChildItem -LiteralPath $Dir -Force -ErrorAction SilentlyContinue)) {
            foreach ($pt in $Patterns) {
                if ($it.Name -like $pt) {
                    try { Remove-Item -LiteralPath $it.FullName -Recurse -Force -ErrorAction SilentlyContinue } catch {}
                    break
                }
            }
        }
        try { if (-not (Get-ChildItem -LiteralPath $Dir -Force -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $Dir -Force -ErrorAction SilentlyContinue } } catch {}
    }

    function Remove-PipOwned {
        Remove-OwnedItems (Join-Path $PyDir 'Scripts') @('pip*.exe')
        Remove-OwnedItems (Join-Path $PyDir 'Lib\site-packages') @('pip', 'pip-*', 'pillow', 'pillow-*', 'pillow.libs', 'PIL',
            'setuptools', 'setuptools-*', 'pkg_resources', '_distutils_hack', 'distutils-precedence.pth', 'wheel', 'wheel-*', '__pycache__')
        try {
            $lib = Join-Path $PyDir 'Lib'
            if ((Test-Path -LiteralPath $lib) -and -not (Get-ChildItem -LiteralPath $lib -Force -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath $lib -Force -ErrorAction SilentlyContinue }
        }
        catch {}
    }

    function Remove-PyOwned([string]$Zip = '') {
        if (-not (Test-Path -LiteralPath $PyDir)) { return }
        $names = New-Object System.Collections.Generic.List[string]
        if (Test-Path -LiteralPath $PyManifest) {
            foreach ($ln in @(Get-Content -LiteralPath $PyManifest -ErrorAction SilentlyContinue)) {
                $n = ("$ln" -split '\|')[0]
                if ($n) { $names.Add($n) }
            }
        }
        if ($Zip -and (Test-Path -LiteralPath $Zip)) {
            try {
                Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction SilentlyContinue
                $zf = [IO.Compression.ZipFile]::OpenRead($Zip)
                try { foreach ($e in $zf.Entries) { $top = ($e.FullName -replace '\\', '/').Split('/')[0]; if ($top) { $names.Add($top) } } } finally { $zf.Dispose() }
            }
            catch {}
        }
        Remove-PipOwned
        $pat = @($names | Select-Object -Unique) + @('python*', 'vcruntime*', '*.pyd', 'libcrypto*', 'libssl*', 'libffi*', 'sqlite3.dll', 'LICENSE.txt')
        Remove-OwnedItems $PyDir $pat
        try { if (Test-Path -LiteralPath $PyManifest) { Remove-Item -LiteralPath $PyManifest -Force -ErrorAction SilentlyContinue } } catch {}
    }

    function Remove-FfOwned {
        Remove-OwnedItems $FfDir @('ffmpeg.exe', 'ffprobe.exe', 'source.txt')
    }

    function Clear-Partial {
        try { if ($needPy) { Remove-PyOwned (Join-Path $Tmp 'python-embed.zip') } } catch {}
        try { if (Test-Path $Tmp) { Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue } } catch {}
        try { if (Test-Path $Ready) { Remove-Item -Force $Ready -ErrorAction SilentlyContinue } } catch {}
        try { if ((-not $needPy) -and $needPip) { Remove-PipOwned } } catch {}
    }

    function Read-Choice([string]$Keys, [string]$Default = '') {
        try { if ([Console]::CursorLeft -eq 0) { Write-Host -NoNewline "  ${MUT}type the letter, then press Enter $ARR$RST " } } catch {}
        $buf = ''
        while ($true) {
            $k = $null
            try { $k = [Console]::ReadKey($true) }
            catch {
                while ($true) {
                    $x = (Read-Host '  type the letter, then press Enter').Trim().ToLower()
                    if ($x -eq '') { $x = $Default }
                    if ($x -ne '') { $x = $x.Substring(0, 1); if ($Keys.Contains($x)) { return $x } }
                }
            }
            if ($k.Key -eq 'Enter') {
                $c = $buf
                if ($c -eq '') { $c = $Default }
                if ($c -ne '') { Write-Host ''; return $c }
            }
            elseif ($k.Key -eq 'Backspace') {
                if ($buf -ne '') { $buf = ''; Write-Host -NoNewline "`b `b" }
            }
            elseif ([int]$k.KeyChar -ge 32) {
                $ch = $k.KeyChar.ToString().ToLower()
                if ($Keys.Contains($ch)) {
                    if ($buf -ne '') { Write-Host -NoNewline "`b `b" }
                    $buf = $ch; Write-Host -NoNewline $ch.ToUpper()
                }
            }
        }
    }

    $script:Pre = $null
    function Start-WebPrefetch($Reqs) {
        $jobs = @()
        foreach ($r in $Reqs) {
            try {
                $rq = [Net.HttpWebRequest]::Create($r.url)
                $rq.UserAgent = 'ProjectLeo-Setup'
                $rq.Timeout = 5000
                $rq.ReadWriteTimeout = 5000
                $rq.AutomaticDecompression = [Net.DecompressionMethods]'GZip,Deflate'
                $isLoc = $false
                if ($r.loc) { $rq.AllowAutoRedirect = $false; $isLoc = $true }
                $jobs += @{ key = $r.key; loc = $isLoc; task = $rq.GetResponseAsync() }
            }
            catch {}
        }
        return @{ jobs = $jobs; out = $null; ff = '' }
    }
    function Get-Prefetch([string[]]$Keys, [int]$TimeoutMs = 4500) {
        $pre = $script:Pre
        if (-not $pre) { return $null }
        if (-not $pre.res) { $pre.res = @{} }
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $out = @{}
        foreach ($k in $Keys) {
            if ($pre.res.ContainsKey($k)) { $out[$k] = $pre.res[$k]; continue }
            $val = ''
            foreach ($j in $pre.jobs) {
                if ($j.key -ne $k) { continue }
                try {
                    $left = [int][Math]::Max(300, $TimeoutMs - $sw.ElapsedMilliseconds)
                    if (-not $j.task.Wait($left)) { break }
                    $resp = $j.task.Result
                    try {
                        if ($j.loc) { $val = [string]$resp.Headers['Location'] }
                        else {
                            $sr = New-Object IO.StreamReader($resp.GetResponseStream())
                            try { $val = $sr.ReadToEnd() } finally { $sr.Close() }
                        }
                    }
                    finally { $resp.Close() }
                }
                catch {}
            }
            $pre.res[$k] = $val
            $out[$k] = $val
        }
        return $out
    }

    function Get-WebParallel($Reqs, [int]$TimeoutMs = 8000) {
        $out = @{}
        $jobs = @()
        foreach ($r in $Reqs) {
            $out[$r.key] = ''
            try {
                $rq = [Net.HttpWebRequest]::Create($r.url)
                $rq.UserAgent = 'ProjectLeo-Setup'
                $rq.Timeout = $TimeoutMs
                $rq.ReadWriteTimeout = $TimeoutMs
                $rq.AutomaticDecompression = [Net.DecompressionMethods]'GZip,Deflate'
                $isLoc = $false
                if ($r.loc) { $rq.AllowAutoRedirect = $false; $isLoc = $true }
                $jobs += @{ key = $r.key; loc = $isLoc; task = $rq.GetResponseAsync() }
            }
            catch {}
        }
        $sw = [Diagnostics.Stopwatch]::StartNew()
        foreach ($j in $jobs) {
            try {
                $left = [int][Math]::Max(300, $TimeoutMs + 1500 - $sw.ElapsedMilliseconds)
                if (-not $j.task.Wait($left)) { continue }
                $resp = $j.task.Result
                try {
                    if ($j.loc) { $out[$j.key] = [string]$resp.Headers['Location'] }
                    else {
                        $sr = New-Object IO.StreamReader($resp.GetResponseStream())
                        try { $out[$j.key] = $sr.ReadToEnd() } finally { $sr.Close() }
                    }
                }
                finally { $resp.Close() }
            }
            catch {}
        }
        return $out
    }

    function ConvertTo-Ver([string]$s) {
        if ("$s" -match '^(\d+(?:\.\d+){1,3})') { try { return [version]$Matches[1] } catch {} }
        return $null
    }

    function Test-PyReq([string]$Spec) {
        if (-not $Spec) { return $true }
        $Spec = [Net.WebUtility]::HtmlDecode($Spec)
        $pv = [version]$PyVer
        foreach ($c in ($Spec -split ',')) {
            $c = $c.Trim()
            if ($c -match '^(>=|<=|>|<)\s*(\d+(?:\.\d+)*)$') {
                $op = $Matches[1]
                $parts = $Matches[2].Split('.')
                if ($parts.Count -lt 2) { $parts += '0' }
                $v = [version]($parts -join '.')
                if ($op -eq '>=' -and -not ($pv -ge $v)) { return $false }
                if ($op -eq '>' -and -not ($pv -gt $v)) { return $false }
                if ($op -eq '<=' -and -not ($pv -le $v)) { return $false }
                if ($op -eq '<' -and -not ($pv -lt $v)) { return $false }
            }
        }
        return $true
    }

    function Select-Wheel([string]$Html, [string]$Rx) {
        $best = $null; $bestV = $null
        foreach ($m in [regex]::Matches($Html, '<a\s[^>]*>', 'IgnoreCase')) {
            $t = $m.Value
            if ($t -match 'data-yanked') { continue }
            $h = [regex]::Match($t, $Rx, 'IgnoreCase')
            if (-not $h.Success) { continue }
            $rp = [regex]::Match($t, 'data-requires-python="([^"]*)"')
            if ($rp.Success -and -not (Test-PyReq $rp.Groups[1].Value)) { continue }
            $v = [version]$h.Groups[3].Value
            if ($null -eq $bestV -or $v -gt $bestV) {
                $bestV = $v
                $best = @{ url = $h.Groups[1].Value; name = $h.Groups[2].Value; ver = $h.Groups[3].Value; sha = $h.Groups[4].Value.ToLower() }
            }
        }
        return $best
    }

    function Find-Wheel([string]$Project, [string]$Rx) {
        $r = Get-WebParallel @(@{ key = 'x'; url = "https://pypi.org/simple/$Project/" }) 30000
        if (-not $r['x']) { return $null }
        return (Select-Wheel $r['x'] $Rx)
    }

    function Select-Btbn([string]$Text) {
        $best = $null; $bestV = $null
        foreach ($ln in ("$Text" -split "`n")) {
            if ($ln -match '^([0-9a-fA-F]{64})\s+\*?(ffmpeg-n(\d+\.\d+)-latest-win64-gpl-\3\.zip)\s*$') {
                $sha = $Matches[1].ToLower(); $name = $Matches[2]; $ver = $Matches[3]
                $v = [version]$ver
                if ($null -eq $bestV -or $v -gt $bestV) { $bestV = $v; $best = @{ ver = $ver; name = $name; sha = $sha } }
            }
        }
        return $best
    }

    function Test-UrlOk([string]$Url) {
        try {
            $rq = [Net.HttpWebRequest]::Create($Url)
            $rq.Method = 'HEAD'; $rq.UserAgent = 'ProjectLeo-Setup'; $rq.Timeout = 8000
            $rs = $rq.GetResponse(); $ok = ([int]$rs.StatusCode -eq 200); $rs.Close()
            return $ok
        }
        catch { return $false }
    }

    function Get-LatestPython([string]$Index) {
        $mm = $PyFloor.Split('.')[0] + '\.' + $PyFloor.Split('.')[1]
        $c = @()
        foreach ($m in [regex]::Matches($Index, 'href="(' + $mm + '\.(\d+))/"')) { $c += [version]$m.Groups[1].Value }
        $c = @($c | Sort-Object -Descending | Select-Object -First 4)
        foreach ($v in $c) {
            if ($v -lt [version]$PyFloor) { break }
            if (Test-UrlOk "https://www.python.org/ftp/python/$v/python-$v-embed-$kind.zip") { return $v.ToString() }
        }
        return ''
    }

    function Get-FileMulti($Urls, [string]$Out, [string]$Label) {
        $script:SrcFails = New-Object System.Collections.Generic.List[string]
        for ($i = 0; $i -lt $Urls.Count; $i++) {
            if ($Urls.Count -gt 1) { P "  ${MUT}Source $($i + 1)/$($Urls.Count): $($Urls[$i].name)$RST" }
            try { Get-FileBar $Urls[$i].url $Out $Label; return }
            catch {
                $msg = $_.Exception.Message
                if (-not (Test-Internet)) { throw }
                $why = $script:LastDlReason
                if (-not $why) { $why = Get-ShortReason $msg }
                Add-SrcFail $Urls[$i].name $why
                if ($i -lt $Urls.Count - 1) { P "  ${MUT}Trying the next source...$RST" }
            }
        }
        Throw-Unavailable $Label
    }

    function Remove-TmpDir {
        try { if (Test-Path -LiteralPath $Tmp) { Remove-Item -Recurse -Force -LiteralPath $Tmp -ErrorAction SilentlyContinue } } catch {}
        try { if ((Test-Path -LiteralPath $Cache) -and -not (Get-ChildItem -LiteralPath $Cache -Force -ErrorAction SilentlyContinue)) { Remove-Item -Force -LiteralPath $Cache -ErrorAction SilentlyContinue } } catch {}
    }

    function Get-Latest([string]$FfSrc = '') {
        $reqs = @(@{ key = 'pip'; url = 'https://pypi.org/simple/pip/' }, @{ key = 'pil'; url = 'https://pypi.org/simple/pillow/' }, @{ key = 'py'; url = 'https://www.python.org/ftp/python/' })
        if ($FfSupported -and $FfSrc -eq 'gyan') {
            $reqs += @{ key = 'tag'; url = 'https://github.com/GyanD/codexffmpeg/releases/latest'; loc = $true }
            $reqs += @{ key = 'gver'; url = 'https://www.gyan.dev/ffmpeg/builds/release-version' }
        }
        if ($FfSupported -and $FfSrc -eq 'btbn') {
            $reqs += @{ key = 'btbn'; url = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256' }
        }
        $r = $null
        if ($script:Pre -and $script:Pre.ff -eq $FfSrc) { $r = Get-Prefetch @($reqs | ForEach-Object { $_.key }) }
        if (-not $r) { $r = Get-WebParallel $reqs 4500 }
        $L = @{ pip = $null; pil = $null; ffnum = $null; ffver = ''; ffsrc = $FfSrc; py = '' }
        if ($r['py']) { $L.py = Get-LatestPython $r['py'] }
        if ($r['pip']) { $L.pip = Select-Wheel $r['pip'] $PipRx }
        if ($r['pil']) { $L.pil = Select-Wheel $r['pil'] $PilRx }
        if ($FfSupported -and $FfSrc -eq 'gyan') {
            if ("$($r['tag'])" -match '/tag/(\d+(?:\.\d+)+)\s*$') { $L.ffver = $Matches[1]; $L.ffnum = ConvertTo-Ver $Matches[1] }
            if (-not $L.ffnum) {
                $gv = ("$($r['gver'])").Trim()
                if ($gv -match '^\d+(\.\d+)+$') { $L.ffver = $gv; $L.ffnum = ConvertTo-Ver $gv }
            }
        }
        if ($FfSupported -and $FfSrc -eq 'btbn') {
            $b = Select-Btbn $r['btbn']
            if ($b) { $L.ffver = $b.ver; $L.ffnum = ConvertTo-Ver $b.ver }
        }
        return $L
    }

    function Get-Updates($St, $L) {
        $u = New-Object System.Collections.Generic.List[object]
        $iv = ConvertTo-Ver $St.py.ver
        if ($L.py -and $iv -and ([version]$L.py) -gt $iv) { $u.Add(@{ key = 'py'; name = 'Python'; from = $St.py.ver; to = $L.py; mb = $pySize }) }
        $iv = ConvertTo-Ver $St.pip.ver
        if ($L.pip -and $iv -and ([version]$L.pip.ver) -gt $iv) { $u.Add(@{ key = 'pip'; name = 'pip'; from = $St.pip.ver; to = $L.pip.ver; mb = 2 }) }
        $iv = ConvertTo-Ver $St.pil.ver
        if ($L.pil -and $iv -and ([version]$L.pil.ver) -gt $iv) { $u.Add(@{ key = 'pil'; name = 'Pillow'; from = $St.pil.ver; to = $L.pil.ver; mb = 7 }) }
        if ($FfSupported -and $St.ff.state -eq 'ok' -and $L.ffnum -and $L.ffnum -gt $St.ff.num) {
            $from = $St.ff.num.ToString(); if ($St.ff.num.Major -eq 0) { $from = 'dev build' }
            $fam = 'gyan.dev build'; if ($St.ff.src -eq 'btbn') { $fam = 'BtbN build' }
            $u.Add(@{ key = 'ff'; name = 'ffmpeg + ffprobe'; from = $from; to = ($L.ffver + ' (' + $fam + ', stable)'); mb = $ffSize })
        }
        return $u.ToArray()
    }

    function Install-Pillow {
        $script:SrcFails = New-Object System.Collections.Generic.List[string]
        $ok = $false
        P "  ${MUT}Source 1/2: pypi.org (ready-made Pillow file)$RST"
        $script:LastDlReason = ''
        try {
            $w = Find-Wheel 'pillow' $PilRx
            if (-not $w) { throw 'file list not available' }
            $whl = Join-Path $Tmp $w.name
            Get-FileBar $w.url $whl ('Pillow ' + $w.ver)
            $h = (Get-FileHash -Algorithm SHA256 -LiteralPath $whl).Hash.ToLower()
            if ($h -ne $w.sha) { throw 'checksum does not match (corrupt download)' }
            P "  $GRN$CHK$RST ${MUT}checksum OK$RST"
            $rc = Invoke-Watched $PyExe "-m pip install --no-index --no-deps --force-reinstall -q --no-warn-script-location --disable-pip-version-check `"$whl`"" -Local
            if ($rc -ne 0) { throw 'installing the file failed' }
            $ok = $true
        }
        catch {
            if (-not (Test-Internet)) { throw 'Internet connection lost' }
            $why = $script:LastDlReason
            if (-not $why) { $why = Get-ShortReason $_.Exception.Message }
            Add-SrcFail 'pypi.org (ready-made file)' $why
        }
        if (-not $ok) {
            P "  ${MUT}Source 2/2: pip (downloads Pillow from pypi.org itself)$RST"
            try {
                $rc = Invoke-Watched $PyExe "-m pip install --force-reinstall -q --progress-bar off --no-cache-dir --timeout 20 --retries 1 --no-warn-script-location --disable-pip-version-check `"$PillowSpec`""
                if ($rc -ne 0) { throw 'pip could not download or install it' }
                $ok = $true
            }
            catch {
                if (-not (Test-Internet)) { throw 'Internet connection lost' }
                Add-SrcFail 'pip (pypi.org)' (Get-ShortReason $_.Exception.Message)
            }
        }
        if (-not $ok) { Throw-Unavailable 'Pillow' }
    }

    function Update-Pip {
        $script:SrcFails = New-Object System.Collections.Generic.List[string]
        $script:LastDlReason = ''
        try {
            $w = Find-Wheel 'pip' $PipRx
            if (-not $w) { throw 'file list not available' }
            $whl = Join-Path $Tmp $w.name
            Get-FileBar $w.url $whl ('pip ' + $w.ver)
            $h = (Get-FileHash -Algorithm SHA256 -LiteralPath $whl).Hash.ToLower()
            if ($h -ne $w.sha) { throw 'checksum does not match (corrupt download)' }
            P "  $GRN$CHK$RST ${MUT}checksum OK$RST"
            $rc = Invoke-Watched $PyExe "-m pip install --no-index --no-deps --force-reinstall -q --no-warn-script-location --disable-pip-version-check `"$whl`"" -Local
            if ($rc -ne 0) { throw 'installing the file failed' }
        }
        catch {
            if (-not (Test-Internet)) { throw 'Internet connection lost' }
            $why = $script:LastDlReason
            if (-not $why) { $why = Get-ShortReason $_.Exception.Message }
            Add-SrcFail 'pypi.org' $why
            Throw-Unavailable 'pip update'
        }
    }

    function Get-FfmpegSources([string]$Prefer = '', [bool]$Only = $false) {
        $list = New-Object System.Collections.Generic.List[object]
        $r = Get-WebParallel @(
            @{ key = 'tag'; url = 'https://github.com/GyanD/codexffmpeg/releases/latest'; loc = $true },
            @{ key = 'btbn'; url = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256' },
            @{ key = 'gver'; url = 'https://www.gyan.dev/ffmpeg/builds/release-version' },
            @{ key = 'gsha'; url = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256' }) 8000
        $tag = ''
        if ("$($r['tag'])" -match '/tag/(\d+(?:\.\d+)+)\s*$') { $tag = $Matches[1] }
        $gver = ("$($r['gver'])").Trim()
        if ($gver -notmatch '^\d+(\.\d+)+$') { $gver = '' }
        $gsha = ''
        if ("$($r['gsha'])" -match '([0-9a-fA-F]{64})') { $gsha = $Matches[1].ToLower() }
        if (-not $tag) { $tag = $gver }
        if (-not $tag) { Add-SrcFail 'GyanD/codexffmpeg (gyan.dev build)' 'release info not available - skipped' }
        if ($tag) {
            $sha = ''
            if ($gver -and $gver -eq $tag) { $sha = $gsha }
            $list.Add(@{ name = 'GyanD/codexffmpeg (gyan.dev build)'; url = "https://github.com/GyanD/codexffmpeg/releases/download/$tag/ffmpeg-$tag-essentials_build.zip"; sha = $sha; vendor = 'gyan' })
        }
        $list.Add(@{ name = 'www.gyan.dev (gyan.dev build)'; url = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'; sha = $gsha; vendor = 'gyan' })
        $b = Select-Btbn $r['btbn']
        if (-not $b) { Add-SrcFail 'BtbN/FFmpeg-Builds' 'release list not available - skipped' }
        if ($b) { $list.Add(@{ name = 'BtbN/FFmpeg-Builds (larger file, ~190 MB)'; url = ('https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/' + $b.name); sha = $b.sha; vendor = 'btbn' }) }
        if ($Prefer) {
            $same = @($list | Where-Object { $_.vendor -eq $Prefer })
            $other = @($list | Where-Object { $_.vendor -ne $Prefer })
            if ($Only) { return $same }
            return @($same + $other)
        }
        return $list.ToArray()
    }

    function Install-FfmpegCore([string]$Prefer = '', [bool]$Only = $false, [bool]$AllowSkip = $false) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $stage = Join-Path $Tmp 'ffnew'
        $zipPath = Join-Path $Tmp 'ffmpeg.zip'
        $script:SrcFails = New-Object System.Collections.Generic.List[string]
        $srcs = @(Get-FfmpegSources $Prefer $Only)
        $script:DlSkipOk = $AllowSkip
        $done = $false; $lastErr = ''
        for ($i = 0; $i -lt $srcs.Count; $i++) {
            $s = $srcs[$i]
            $minSp = 0.5
            if ($i -eq $srcs.Count - 1) { $minSp = 0 }
            $script:LastDlReason = ''
            $script:StickSrc = $false; $script:DlAction = ''; $script:DlBuf = ''
            P "  ${MUT}Source $($i + 1)/$($srcs.Count): $($s.name)$RST"
            if ($AllowSkip) { P "  $AMB${BLD}S$RST ${MUT}skip (update later)$RST   $AMB${BLD}C$RST ${MUT}change source$RST   $AMB${BLD}K$RST ${MUT}stick to this source$RST" }
            else { P "  $AMB${BLD}C$RST ${MUT}change source$RST   $AMB${BLD}K$RST ${MUT}stick to this source$RST   ${MUT}(ffmpeg + ffprobe are required - Leo cannot start without them)$RST" }
            P "  ${MUT}type the letter, then press Enter - it works while the bar is moving$RST"
            try {
                $viaCurl = $false
                try { Get-FileBar $s.url $zipPath 'ffmpeg' $minSp }
                catch {
                    if ($script:DlAction -or (-not (Test-Internet)) -or ($script:LastDlReason -match '^(HTTP|Source too slow|Internet)')) { throw }
                    $viaCurl = $true
                }
                if ($viaCurl) {
                    P "  ${MUT}Trying another download method...$RST"
                    Get-FileCurl $s.url $zipPath 'ffmpeg'
                }
                if ($s.sha) {
                    $hh = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLower()
                    if ($hh -ne $s.sha) { throw 'checksum does not match' }
                    P "  $GRN$CHK$RST ${MUT}checksum OK$RST"
                }
                P "  ${MUT}Unpacking ffmpeg.exe + ffprobe.exe...$RST"
                if (Test-Path -LiteralPath $stage) { Remove-Item -Recurse -Force -LiteralPath $stage }
                New-Item -ItemType Directory -Force -Path $stage | Out-Null
                $newExe = Join-Path $stage 'ffmpeg.exe'
                $newFp = Join-Path $stage 'ffprobe.exe'
                $zf = [IO.Compression.ZipFile]::OpenRead($zipPath)
                try {
                    foreach ($pair in @(@('ffmpeg.exe', $newExe), @('ffprobe.exe', $newFp))) {
                        $want = '*/bin/' + $pair[0]
                        $e = $zf.Entries | Where-Object { ($_.FullName -replace '\\', '/') -like $want } | Select-Object -First 1
                        if (-not $e) { throw ($pair[0] + ' not found inside the download') }
                        [IO.Compression.ZipFileExtensions]::ExtractToFile($e, $pair[1], $true)
                    }
                }
                finally { $zf.Dispose() }
                $info = Read-FfInfo $newExe
                if (-not $info.ok) { throw ('the download was rejected: ' + $info.why) }
                $fpi = Read-FfInfo $newFp 'ffprobe'
                if (-not $fpi.ok) { throw ('the download was rejected: ' + $fpi.why) }
                if ($fpi.src -ne $info.src -or $fpi.num -ne $info.num) { throw 'the download was rejected: ffmpeg.exe and ffprobe.exe are from different builds' }
                Write-FfMark (Join-Path $stage 'source.txt') $info.src ((Get-Item -LiteralPath $newExe).Length) ((Get-Item -LiteralPath $newFp).Length)
                if (Test-Path -LiteralPath $FfDir) {
                    Remove-FfOwned
                    New-Item -ItemType Directory -Force -Path $FfDir | Out-Null
                    foreach ($sf in @(Get-ChildItem -LiteralPath $stage -File)) { Move-Item -LiteralPath $sf.FullName -Destination (Join-Path $FfDir $sf.Name) -Force }
                    Remove-Item -Recurse -Force -LiteralPath $stage -ErrorAction SilentlyContinue
                }
                else {
                    Move-Item -LiteralPath $stage -Destination $FfDir
                }
                $done = $true
                break
            }
            catch {
                $lastErr = $_.Exception.Message
                if ($script:DlAction -eq 'skip' -and $AllowSkip) { throw 'USER-SKIP' }
                if ($script:DlAction -eq 'change') {
                    $script:DlAction = ''
                    P "  ${MUT}Changing source...$RST"
                    if ($i -ge $srcs.Count - 1) { $i = -1 }
                    continue
                }
                if (-not (Test-Internet)) { throw 'Internet connection lost' }
                $why = $script:LastDlReason
                if (-not $why) { $why = Get-ShortReason $lastErr }
                Add-SrcFail $s.name $why
                if ($i -lt $srcs.Count - 1) { P "  ${MUT}Trying the next source...$RST" }
            }
            finally {
                foreach ($f in $zipPath) { if (Test-Path -LiteralPath $f) { Remove-Item -Force -LiteralPath $f -ErrorAction SilentlyContinue } }
                if (Test-Path -LiteralPath $stage) { Remove-Item -Recurse -Force -LiteralPath $stage -ErrorAction SilentlyContinue }
            }
        }
        if (-not $done) { Throw-Unavailable 'ffmpeg' }
    }

    function Install-Ffmpeg([string]$Prefer = '', [bool]$Only = $false, [bool]$AllowSkip = $false) {
        $script:DlKeys = $true; $script:DlBuf = ''; $script:DlAction = ''; $script:StickSrc = $false
        try { while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) } } catch {}
        try { Install-FfmpegCore $Prefer $Only $AllowSkip }
        finally {
            $script:DlSkipOk = $true
            $script:DlKeys = $false; $script:DlBuf = ''; $script:StickSrc = $false
            try { while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) } } catch {}
        }
    }

    function Read-LineNet([string]$Keys = '') {
        try { $null = [Console]::KeyAvailable } catch { return (Read-Host) }
        $buf = ''
        $last = Get-Date
        while ($true) {
            if ([Console]::KeyAvailable) {
                $k = [Console]::ReadKey($true)
                if ($k.Key -eq 'Enter') { Write-Host ''; return $buf }
                elseif ($k.Key -eq 'Backspace') {
                    if ($buf.Length -gt 0) { $buf = $buf.Substring(0, $buf.Length - 1); Write-Host -NoNewline "`b `b" }
                }
                elseif ([int]$k.KeyChar -ge 32) {
                    if ($Keys) {
                        $ch = $k.KeyChar.ToString().ToLower()
                        if ($Keys.Contains($ch)) {
                            if ($buf.Length -gt 0) { Write-Host -NoNewline "`b `b" }
                            $buf = $ch; Write-Host -NoNewline $ch.ToUpper()
                        }
                    }
                    else { $buf += $k.KeyChar; Write-Host -NoNewline $k.KeyChar }
                }
            }
            else {
                Start-Sleep -Milliseconds 50
                if (((Get-Date) - $last).TotalSeconds -ge 3) {
                    $last = Get-Date
                    if (-not (Test-Internet)) { Write-Host ''; return $null }
                }
            }
        }
    }

    function Show-Plan($Items) {
        foreach ($it in $Items) {
            P ("  $AMB" + $it.n + "$RST  $TXT" + $it.name.PadRight(28) + "$RST$MUT" + ('~' + $it.mb + ' MB').PadRight(8) + "$RST$MUT" + $it.src + "$RST")
        }
    }

    function Show-FfInfo {
        P "  ${TXT}${BLD}ffmpeg${RST}  ${MUT}(required) makes video preview thumbnails, extracts embedded cover artwork and subtitles, and remuxes / transcodes media when needed.$RST"
        P "  ${TXT}${BLD}ffprobe${RST} ${MUT}(required) reads media details without changing anything: codec, lossy or lossless, bit depth, channel layout, duration, audio-only vs movie, and whether artwork is embedded.$RST"
        P "  ${MUT}Both come together in one official ${TXT}stable${MUT} build (gyan.dev release or BtbN release branch). Never a nightly / git build.$RST"
    }

    function Show-FfCredit {
        P "  ${MUT}ffmpeg builds by ${TXT}Gyan Doshi$RST ${MUT}(gyan.dev) and ${TXT}BtbN$RST ${MUT}(BtbN/FFmpeg-Builds).$RST"
    }

    function Read-RetryExit {
        $c = Read-Choice 'req'
        if ($c -eq 'q') { return 'e' }
        return $c
    }

    function Wait-Key {
        try { [void][Console]::ReadKey($true) } catch { [void](Read-Host) }
    }

    function Open-Url([string]$Url) {
        try { Start-Process $Url }
        catch { P "  ${RED}$CRS Could not open the browser.$RST ${TXT}Open this link by hand:$RST ${AMB}$Url$RST" }
    }

    function Ask-Redownload {
        P "  ${TXT}Download Project Leo again and copy it over this folder.$RST"
        P "  ${MUT}(This setup never downloads Leo itself, only the runtime it needs.)$RST"
        P ''
        P "  $AMB$BLD$LeoUrl$RST"
        P ''
        P "  ${TXT}If the same error comes back after downloading Leo again, Leo cannot repair it.$RST"
        P "  ${TXT}Please ask for help in the Project Leo support channel:$RST"
        P "  $AMB$BLD$TgUrl$RST"
        P ''
        P "  $AMB${BLD}D$RST ${MUT}= download again$RST     $AMB${BLD}C$RST ${MUT}= support channel$RST     $AMB${BLD}E$RST ${MUT}= exit$RST"
        while ($true) {
            $c = Read-Choice 'dce'
            if ($c -eq 'c') {
                Open-Url $TgUrl
                P "  ${MUT}The support channel was opened in your browser. Press D to download again or E to exit.$RST"
                continue
            }
            if ($c -eq 'd') {
                Open-Url $LeoUrl
                P ''
                P "  $GRN$CHK$RST ${TXT}The download page was opened in your browser.$RST"
                P "  ${MUT}Download the newest release, copy it over this folder, then run Start-Leo.bat again.$RST"
                P "  ${TXT}Still the same error after that? Ask in the support channel:$RST $AMB$BLD$TgUrl$RST"
                P ''
                P "  ${MUT}Press any key to close this window...$RST"
                Wait-Key
            }
            break
        }
        P ''
    }

    function Show-Redownload([string]$Why) {
        P ''
        P $Rule
        P "  $RED$BLD$CRS Project Leo could not repair itself$RST"
        P $Rule
        P ''
        P "  ${TXT}Something went wrong that Leo cannot fix on its own:$RST"
        P ''
        P "     $RED$CRS$RST $TXT$Why$RST"
        P ''
        Ask-Redownload
    }

    function Show-Unavailable {
        $u = $script:Unavail
        P ''
        P $Rule
        P "  $RED$BLD$CRS $($u.what) is unavailable right now$RST"
        P $Rule
        P ''
        P "  ${TXT}Project Leo needs this file to run. It could not be downloaded from any source:$RST"
        P ''
        foreach ($f in $u.fails) {
            $pp = $f -split '\|', 2
            P ("     $RED$CRS$RST $TXT" + $pp[0] + "$RST  $MUT(" + $pp[1] + ")$RST")
        }
        P ''
        P "  ${TXT}${BLD}Leo cannot run right now.$RST ${TXT}Please try again later.$RST"
        P "  ${MUT}The download servers may be busy or down, or this network blocks them.$RST"
        P ''
        P "  $AMB${BLD}R$RST ${MUT}= retry$RST     $AMB${BLD}E$RST ${MUT}= exit$RST"
        return (Read-RetryExit)
    }

    function Invoke-Optional([string]$Name, [scriptblock]$Action, [string]$SkipNote) {
        while ($true) {
            try { $null = & $Action; return $true }
            catch {
                $err = $_.Exception.Message
                if ($err -eq 'USER-SKIP') { return $false }
                if ($err -like 'UNAVAILABLE:*' -and $script:Unavail) { $fails = @($script:Unavail.fails) }
                else { $fails = @('download|' + (Get-ShortReason $err)) }
                $script:Unavail = $null
                P ''
                P "  ${RED}$CRS $Name is not available right now.$RST ${TXT}No source could deliver it:$RST"
                foreach ($f in $fails) {
                    $pp = $f -split '\|', 2
                    P ("     $RED$CRS$RST $TXT" + $pp[0] + "$RST  $MUT(" + $pp[1] + ")$RST")
                }
                P ''
                P "  ${TXT}$SkipNote$RST"
                P ''
                P "  $AMB${BLD}R$RST ${MUT}= retry$RST     $AMB${BLD}S$RST ${MUT}= skip$RST"
                if ((Read-Choice 'rs') -eq 's') { return $false }
                P ''
            }
        }
    }

    function ConvertTo-LeoVer([string]$s) {
        if ("$s" -match '(\d+(?:\.\d+){0,3})') {
            $p = @($Matches[1].Split('.'))
            while ($p.Count -lt 3) { $p += '0' }
            try { return [version](($p | Select-Object -First 4) -join '.') } catch {}
        }
        return $null
    }

    function Get-LeoLatest {
        $r = Get-Prefetch @('leo')
        if (-not $r) { $r = Get-WebParallel @(@{ key = 'leo'; url = $LeoUrl; loc = $true }) 4000 }
        $loc = "$($r['leo'])"
        if (-not $loc) { return @{ state = 'noanswer' } }
        if ($loc -match '/tag/([^/?#\s]+)') {
            $tag = [Uri]::UnescapeDataString($Matches[1])
            if ($tag -match '^[^\d]*(\d+(?:\.\d+){0,3})') {
                $raw = $Matches[1]
                $v = ConvertTo-LeoVer $raw
                if ($v) { return @{ state = 'ok'; ver = $v; text = $raw } }
            }
        }
        return @{ state = 'none' }
    }

    function Show-LeoLine([string]$Note, [bool]$Good) {
        $mark = "$MUT$DOT$RST"
        if ($Good) { $mark = "$GRN$CHK$RST" }
        P ("  $mark ${TXT}Project Leo v$LeoVersion$RST ${MUT}$DOT $Note$RST")
    }

    function Invoke-LeoUpdateCheck {
        if (-not (Test-Internet)) { Show-LeoLine 'offline, update check skipped' $false; return }
        $script:CheckLabel = 'Checking Leo update'
        Show-CheckBar 20 'github.com'
        $lat = @{ state = 'noanswer' }
        try { $lat = Get-LeoLatest } catch {}
        Show-CheckBar 100 'done'
        Clear-CheckLine
        $script:CheckLabel = 'Checking runtime'
        if ($lat.state -eq 'noanswer') { Show-LeoLine 'update check unavailable (GitHub did not answer)' $false; return }
        if ($lat.state -eq 'none') { Show-LeoLine 'no newer release published yet' $true; return }
        $cur = ConvertTo-LeoVer $LeoVersion
        if ((-not $cur) -or (-not ($lat.ver -gt $cur))) { Show-LeoLine 'up to date' $true; return }

        Show-Header 'Update available'
        P ''
        P "  $TXT${BLD}A newer version of Project Leo is available.$RST"
        P ''
        Row 'Installed' ("$MUT" + 'v' + $LeoVersion + "$RST")
        Row 'Latest'    ("$GRN$BLD" + 'v' + $lat.text + "$RST")
        P ''
        P "  $AMB$BLD$LeoUrl$RST"
        P ''
        P "  ${MUT}This window never downloads or installs Leo. ${TXT}Update now${MUT} only opens the page above in$RST"
        P "  ${MUT}your browser. ${TXT}Later${MUT} starts Leo as it is; this question comes back on every start.$RST"
        P ''
        Write-Host -NoNewline "  $AMB${BLD}Update Leo now or later?$RST $MUT(type U = update now, L = later, then Enter)$RST $MUT$ARR$RST "
        if ((Read-Choice 'ul' 'l') -eq 'l') {
            P ''
            Show-LeoLine ('v' + $lat.text + ' is available (skipped for now)') $false
            return
        }
        Open-Url $LeoUrl
        P ''
        P "  $GRN$CHK$RST ${TXT}The download page was opened in your browser.$RST"
        P "  ${MUT}Download the newest release, copy it over this folder, then run Start-Leo.bat again.$RST"
        P ''
        P "  ${MUT}Press any key to close this window...$RST"
        Wait-Key
        exit 4
    }

    function Show-Header([string]$Mode = '') {
        P ''
        P $Rule
        if ($Mode -eq '') { if ($fresh) { $Mode = 'First-time setup' } else { $Mode = 'Runtime check' } }
        P ("  $GLD$BLD" + ('Project Leo  ' + $DOT + '  ' + $Mode) + $RST)
        P $Rule
    }

    function Show-MissingLeo([string[]]$Files) {
        P ''
        P $Rule
        P ("  $RED$BLD$CRS Project Leo files are missing$RST")
        P $Rule
        P ''
        P "  ${TXT}Leo cannot start. These files were not found in its folder:$RST"
        P ''
        $n = 0
        foreach ($f in $Files) {
            if ($n -ge 12) { P ('     ' + $MUT + '... and ' + ($Files.Count - 12) + ' more' + $RST); break }
            P "     $RED$CRS$RST $TXT$f$RST"
            $n++
        }
        P ''
        Ask-Redownload
    }

    function Show-NoInternet([string]$Headline = 'No internet connection.', [string[]]$Extra = @()) {
        while ($true) {
            Show-Header
            P ''
            P "  ${RED}${CRS} $Headline$RST"
            foreach ($e in $Extra) { P "  $TXT$e$RST" }
            P ''
            P "  $TXT${BLD}Why is internet needed?$RST"
            if ($fresh) {
                P "  ${MUT}Leo runs on its own private copy of Python, so you do not have to install$RST"
                P "  ${MUT}anything yourself. That copy has to be downloaded once.$RST"
            }
            else {
                P "  ${MUT}A part of Leo's own runtime is missing or damaged and has to be downloaded again.$RST"
            }
            Title 'What will be downloaded'
            Show-Plan $Plan
            Title 'Where it will be saved'
            P "  $TXT$BLD$RT$RST"
            P "  ${MUT}Inside Leo's own folder. Nothing is installed system-wide, no admin needed.$RST"
            Title 'What to do'
            P "  ${TXT}Connect this PC to a network ${BLD}with internet${RST}${TXT}, then press ${AMB}${BLD}R${RST}${TXT} to retry.$RST"
            P "  ${MUT}Internet is needed only for setup, repairs and update checks. Day to day Leo works$RST"
            P "  ${MUT}with no internet, on any local network (Wi-Fi, LAN cable, router, hotspot...).$RST"
            P ''
            P "  $AMB${BLD}R$RST ${MUT}= retry$RST     $AMB${BLD}E$RST ${MUT}= exit$RST"
            if ((Read-RetryExit) -eq 'e') { P ''; exit 4 }
            P ''
            P "  ${MUT}Checking connection...$RST"
            if (Test-Internet) { return }
            $Headline = 'Still no internet connection.'
            $Extra = @()
        }
    }

    function Show-Part([string]$Name, $Res, [bool]$Needed, [string]$Dep) {
        if (-not $Needed) { Row $Name ("$GRN$CHK$RST $TXT" + $Res.ver + "$RST"); return }
        if ($Res.skip -or $Res.ok) { Row $Name ("$GLD$DWN will be downloaded again$RST  ${MUT}(it needs $Dep)$RST"); return }
        $first = $true
        $shown = 0
        foreach ($w in $Res.why) {
            if ($shown -ge 4) { Sub '' ('... and ' + ($Res.why.Count - 4) + ' more'); break }
            if ($first) { Row $Name ("$RED$CRS$RST $TXT$w$RST"); $first = $false } else { Sub '' $w }
            $shown++
        }
    }

    function Show-FfRow($Res) {
        if ($Res.state -eq 'ok') { Row 'ffmpeg' ("$GRN$CHK$RST $TXT" + $Res.ver + "$RST") }
        else { Row 'ffmpeg' ("$RED$CRS$RST ${TXT}ffmpeg + ffprobe missing - required, will be downloaded$RST") }
    }

    function Show-Check {
        Show-Header
        P ''
        P "  $TXT${BLD}Leo checked its own runtime (files and versions).$RST"
        P ''
        Show-Part 'Python' $State.py  $needPy  'nothing'
        Show-Part 'pip'    $State.pip $needPip 'Python'
        Show-Part 'Pillow' $State.pil $needPil 'pip'
        if ($FfSupported) { Show-FfRow $State.ff }
        if ($needFf) { P ''; Show-FfInfo; Show-FfCredit }
        Title 'Will be downloaded'
        Show-Plan $Plan
        P ''
        P "  ${MUT}About $total MB in total (newest stable versions). Leo starts right after this.$RST"
        P "  ${MUT}Downloads go to ${TXT}$Tmp${MUT} first and are deleted afterwards.$RST"
        P ''
    }

    function Show-Fresh {
        Show-Header
        P ''
        P "  $TXT${BLD}Project Leo needs Python and Pillow to run.$RST"
        P "  ${RED}They are not set up for Leo yet.$RST"
        P ''
        $sysPy = ''
        try {
            $ErrorActionPreference = 'Continue'
            $o = & python -c "import sys;print(sys.version.split()[0])" 2>$null
            if ($LASTEXITCODE -eq 0 -and "$o" -match '^\d+\.\d+\.\d+') { $sysPy = "$o".Trim() }
        }
        catch {}
        $ErrorActionPreference = 'Stop'
        Row 'This PC' "${TXT}Windows $bits ($kind)$RST"
        if ($sysPy) { Row 'Python' "$RED$CRS not set up for Leo$RST   ${MUT}(Python $sysPy is on this PC - Leo will not touch it)$RST" }
        else { Row 'Python' "$RED$CRS not found$RST   ${MUT}(no Python on this PC)$RST" }
        Row 'Pillow'   "$RED$CRS not set up for Leo$RST   ${MUT}(needed for photo thumbnails and music cover art)$RST"
        if ($FfSupported) { Row 'ffmpeg' "$RED$CRS not set up for Leo$RST   ${MUT}(ffmpeg + ffprobe are required)$RST" }
        if ($needFf) { P ''; Show-FfInfo; Show-FfCredit }
        Title 'Will be downloaded'
        Show-Plan $Plan
        P ''
        P "  ${MUT}About $total MB in total (newest stable versions). Internet is needed for this setup.$RST"
        Title 'Where it will be installed'
        P "  $TXT$BLD$RT$RST"
        P "  ${MUT}Inside Leo's own folder: nothing is installed system-wide, no admin needed,$RST"
        P "  ${MUT}no PATH changes. To remove it later, just delete the ${TXT}core\runtime${MUT} folder.$RST"
        P "  ${MUT}Downloads go to ${TXT}$Tmp${MUT} first and are deleted afterwards.$RST"
        P ''
    }

    function Write-RuntimeOk($St, [string]$Note = '') {
        $ffTxt = ''
        if ($FfSupported) {
            if ($St.ff.state -eq 'ok') { $ffTxt = " $DOT ffmpeg + ffprobe " + $St.ff.ver } else { $ffTxt = " $DOT ffmpeg + ffprobe MISSING" }
        }
        P (("  $GRN$CHK$RST ${TXT}Runtime OK$RST ${MUT}(Python " + $St.py.ver + " $DOT pip " + $St.pip.ver + " $DOT Pillow " + $St.pil.ver + $ffTxt + ")$RST") + $Note)
    }

    Remove-TmpDir
    try { Remove-Item -Recurse -Force -LiteralPath (Join-Path $RT 'tmp'), (Join-Path $RT 'check.py') -ErrorAction SilentlyContinue } catch {}
    $leoMissing = @(Test-LeoFiles)
    if ($leoMissing.Count -gt 0) { Show-MissingLeo $leoMissing; exit 5 }

    trap {
        $te = $_.Exception.Message
        Remove-TmpDir
        Show-Redownload $te
        exit 5
    }

    try {
        $preReqs = @(@{ key = 'leo'; url = $LeoUrl; loc = $true },
            @{ key = 'pip'; url = 'https://pypi.org/simple/pip/' }, @{ key = 'pil'; url = 'https://pypi.org/simple/pillow/' }, @{ key = 'py'; url = 'https://www.python.org/ftp/python/' })
        $preFf = ''
        if ($FfSupported -and (Test-Path -LiteralPath $FfMark)) { try { $preFf = ([string](@(Get-Content -LiteralPath $FfMark -ErrorAction Stop)[0]) -split '\|')[0] } catch {} }
        if ($preFf -eq 'gyan') {
            $preReqs += @{ key = 'tag'; url = 'https://github.com/GyanD/codexffmpeg/releases/latest'; loc = $true }
            $preReqs += @{ key = 'gver'; url = 'https://www.gyan.dev/ffmpeg/builds/release-version' }
        }
        elseif ($preFf -eq 'btbn') {
            $preReqs += @{ key = 'btbn'; url = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256' }
        }
        else { $preFf = '' }
        if ([Net.NetworkInformation.NetworkInterface]::GetIsNetworkAvailable()) {
            $script:Pre = Start-WebPrefetch $preReqs
            $script:Pre.ff = $preFf
        }
    }
    catch { $script:Pre = $null }

    Invoke-LeoUpdateCheck

    $fresh = (-not (Test-Path -LiteralPath $PyExe)) -and (-not (Test-Path -LiteralPath $Ready))
    $State = Get-RuntimeState $true
    $firstRound = $true
    $confirmed = $false
    $forcePy = $false
    $ffForce = $false

    function Build-Plan {
        $p = @()
        if ($needPy) { $p += @{ n = 1; name = "Python $PyVer (portable)"; mb = $pySize; src = "https://www.python.org/ftp/python/$PyVer/" } }
        if ($needPip) { $p += @{ n = 2; name = 'pip (newest stable)'; mb = 2; src = 'https://bootstrap.pypa.io/get-pip.py' } }
        if ($needPil) { $p += @{ n = 3; name = 'Pillow 12.x (newest)'; mb = 7; src = 'https://pypi.org/project/Pillow/' } }
        if ($needFf) { $p += @{ n = 4; name = 'ffmpeg + ffprobe (stable)'; mb = $ffSize; src = 'github.com/GyanD/codexffmpeg, github.com/BtbN/FFmpeg-Builds or gyan.dev' } }
        $script:total = 0
        foreach ($it in $p) { $script:total += $it.mb }
        return $p
    }

    try {

        :runtimeCheck while ($true) {
            try {
                if (-not $firstRound) { $State = Get-RuntimeState }
                $firstRound = $false
                if ($State.ff.state -eq 'bad') { Clear-CheckLine; Remove-BadFfmpeg $State.ff; $State.ff = Test-Ffmpeg }

                $needPy = (-not $State.py.ok) -or $forcePy
                $needPip = $needPy -or (-not $State.pip.ok)
                $needPil = $needPip -or (-not $State.pil.ok)
                $needFf = $FfSupported -and ($State.ff.state -ne 'ok')
                $required = $needPy -or $needPip -or $needPil -or $needFf
                Clear-CheckLine

                if (-not $required) {
                    if (-not (Test-Path -LiteralPath $Ready)) { Write-Ready $State }
                    $online = Test-Internet
                    $upd = @()
                    $note = ''
                    if ($online) {
                        $script:CheckLabel = 'Checking for updates'
                        Show-CheckBar 15 'pip + Pillow + ffmpeg'
                        $ffLookSrc = ''
                        if ($State.ff.state -eq 'ok') { $ffLookSrc = [string]$State.ff.src }
                        $L = Get-Latest $ffLookSrc
                        Show-CheckBar 100 'done'
                        Clear-CheckLine
                        $script:CheckLabel = 'Checking runtime'
                        $upd = @(Get-Updates $State $L)
                        if ((-not $L.pip) -and (-not $L.pil)) { $note = " ${MUT}(update check unavailable)$RST" }
                        elseif ($upd.Count -eq 0) { $note = " ${MUT}$DOT up to date$RST" }
                    }
                    if ($upd.Count -eq 0) { Write-RuntimeOk $State $note; break runtimeCheck }

                    Show-Header 'Updates'
                    P ''
                    $doUpd = $false
                    if ($upd.Count -gt 0) {
                        P "  $TXT${BLD}Newer stable versions are available.$RST"
                        P ''
                        $upMb = 0
                        foreach ($u in $upd) { Row $u.name ("$MUT" + $u.from + "$RST  $AMB$RAR$RST  $TXT$BLD" + $u.to + "$RST"); $upMb += $u.mb; if ($u.key -eq 'ff') { $ffUpdNote = $true } }
                        if ($ffUpdNote) { P ''; P "  ${MUT}ffmpeg + ffprobe are updated together, from the same maker as your current build, stable releases only.$RST" }
                        P ''
                        P "  ${MUT}About $upMb MB. Skip to update later - this question comes back on every start while internet is on.$RST"
                        P ''
                        Write-Host -NoNewline "  $AMB${BLD}Update now?$RST $MUT(type Y = yes, update now   N = no, skip, then Enter)$RST $MUT$ARR$RST "
                        $doUpd = ((Read-Choice 'yn' 'n') -eq 'y')
                    }
                    $want = @{ py = $false; pip = $false; pil = $false; ff = $false }
                    if ($doUpd) { foreach ($u in $upd) { $want[$u.key] = $true } }
                    if (-not ($want['py'] -or $want['pip'] -or $want['pil'] -or $want['ff'])) { P ''; Write-RuntimeOk $State; break runtimeCheck }
                    if ($want['py']) {
                        $PyVer = $L.py; $forcePy = $true; $confirmed = $true
                        if ($want['ff']) { $ffForce = $true }
                        P ''; P "  ${MUT}Python $($L.py): Python, pip and Pillow will be set up again.$RST"
                        continue
                    }

                    New-Item -ItemType Directory -Force -Path $RT, $Tmp | Out-Null
                    P ''
                    P $Rule
                    if ($want['pip']) {
                        Step 2 'pip (update)' 'pypi.org (files.pythonhosted.org)' "$Tmp, then $PyDir\Lib\site-packages"
                        if (Invoke-Optional 'pip update' { Update-Pip } 'Leo keeps working with the pip you have now. You will be asked again next time.') { P "  $GRN$CHK$RST ${MUT}pip updated$RST" }
                        else { P ''; P "  ${MUT}pip update skipped.$RST" }
                    }
                    if ($want['pil']) {
                        Step 3 'Pillow (update)' 'pypi.org (files.pythonhosted.org)' "$Tmp, then $PyDir\Lib\site-packages"
                        if (Invoke-Optional 'Pillow update' { Install-Pillow } 'Leo keeps working with the Pillow you have now. You will be asked again next time.') { P "  $GRN$CHK$RST ${MUT}Pillow updated$RST" }
                        else { P ''; P "  ${MUT}Pillow update skipped.$RST" }
                    }
                    if ($want['ff']) {
                        $ffUpdSrc = [string]$State.ff.src
                        Step 4 'ffmpeg + ffprobe (stable update)' 'the same maker as your current build (github.com/GyanD/codexffmpeg + gyan.dev, or github.com/BtbN/FFmpeg-Builds)' "$Tmp, then $FfDir"
                        if (Invoke-Optional 'ffmpeg + ffprobe update' { Install-Ffmpeg $ffUpdSrc $true $true } 'Leo keeps working with the ffmpeg + ffprobe you have now. You will be asked again next time.') { P "  $GRN$CHK$RST ${MUT}ffmpeg + ffprobe updated in $FfDir$RST" }
                        else { P ''; P "  ${MUT}ffmpeg + ffprobe update skipped.$RST" }
                    }
                    Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
                    $After = Get-RuntimeState
                    if (-not ($After.py.ok -and $After.pip.ok -and $After.pil.ok)) { P ''; P "  ${MUT}A part is not healthy after the update - repairing it...$RST"; continue }
                    Write-Ready $After
                    P ''
                    P $Rule
                    Write-RuntimeOk $After
                    Start-Sleep -Seconds 1
                    break runtimeCheck
                }

                $Plan = Build-Plan

                if (-not (Test-Internet)) { Show-NoInternet }
                if ($needPy -and -not $forcePy) {
                    $lp = ''
                    $rr = Get-WebParallel @(@{ key = 'py'; url = 'https://www.python.org/ftp/python/' }) 8000
                    if ($rr['py']) { $lp = Get-LatestPython $rr['py'] }
                    if ($lp) { $PyVer = $lp }
                    $Plan = Build-Plan
                }

                if ($fresh) { Show-Fresh } else { Show-Check }

                if (-not $confirmed) {
                    $lost = $false
                    while ($true) {
                        Write-Host -NoNewline "  $AMB${BLD}Download and set up now?$RST $MUT(type Y = yes   N = no, then Enter)$RST $MUT$ARR$RST "
                        $ans = Read-LineNet 'yn'
                        if ($null -eq $ans) { $lost = $true; break }
                        $ans = $ans.Trim().ToLower()
                        if ($ans -eq 'y' -or $ans -eq 'yes') { $confirmed = $true; break }
                        if ($ans -eq 'n' -or $ans -eq 'no') {
                            P ''
                            P "  ${RED}Cancelled.$RST ${MUT}Project Leo cannot run until the missing files are downloaded.$RST"
                            P "  ${MUT}Run Start-Leo.bat again whenever you are ready.$RST"
                            exit 2
                        }
                        P "  ${RED}Please type Y (yes) or N (no), then press Enter.$RST"
                    }
                    if ($lost) { Show-NoInternet 'Internet connection lost.'; continue }
                }

                $wantFf = ($needFf -or $ffForce)

                New-Item -ItemType Directory -Force -Path $RT, $Tmp | Out-Null
                P ''
                P $Rule

                if ($needPy) {
                    $pyUrl = "https://www.python.org/ftp/python/$PyVer/python-$PyVer-embed-$kind.zip"
                    Step 1 "Python $PyVer" $pyUrl "$Tmp, then $PyDir"
                    $zip = Join-Path $Tmp 'python-embed.zip'
                    Get-FileMulti @(@{ name = 'www.python.org'; url = $pyUrl }) $zip "Python $PyVer"
                    Remove-PyOwned $zip
                    P "  ${MUT}Unpacking...$RST"
                    Expand-Archive -Path $zip -DestinationPath $PyDir -Force
                    if (-not (Test-Path $PyExe)) { throw 'python.exe not found after extracting' }
                    if (-not (Set-Pth)) { throw 'python._pth file not found' }
                    Save-PyManifest
                    P "  $GRN$CHK$RST ${MUT}installed to $PyDir (Leo modules and pip packages enabled)$RST"
                }
                else {
                    Step-Ok 1 "Python $PyVer" ($State.py.ver)
                }

                if ($needPip) {
                    if (-not $needPy) { Remove-PipOwned }
                    Step 2 'pip (package installer)' 'https://bootstrap.pypa.io/get-pip.py (backup: github.com/pypa/get-pip)' "$Tmp, then $PyDir\Lib\site-packages"
                    $gp = Join-Path $Tmp 'get-pip.py'
                    Get-FileMulti @(@{ name = 'bootstrap.pypa.io'; url = 'https://bootstrap.pypa.io/get-pip.py' }, @{ name = 'github.com/pypa/get-pip'; url = 'https://github.com/pypa/get-pip/raw/main/public/get-pip.py' }) $gp 'pip'
                    P "  ${MUT}Installing...$RST"
                    $rc = Invoke-Watched $PyExe "`"$gp`" -q --no-cache-dir --no-warn-script-location --disable-pip-version-check" -Local
                    if ($rc -ne 0) {
                        $script:SrcFails = New-Object System.Collections.Generic.List[string]
                        Add-SrcFail 'pypi.org (get-pip.py downloads pip from here)' 'pip could not be installed'
                        Throw-Unavailable 'pip'
                    }
                    P "  $GRN$CHK$RST ${MUT}pip installed$RST"
                }
                else {
                    Step-Ok 2 'pip' ($State.pip.ver)
                }

                if ($needPil) {
                    Step 3 "Pillow ($PillowSpec)" 'pypi.org (files.pythonhosted.org)' "$Tmp, then $PyDir\Lib\site-packages"
                    Install-Pillow
                    P "  $GRN$CHK$RST ${MUT}Pillow installed$RST"
                }
                else {
                    Step-Ok 3 'Pillow' ($State.pil.ver)
                }

                if (-not $FfSupported) {
                    P ''
                    P "  $GLD$BLD[4/4]$RST $TXT${BLD}ffmpeg$RST  ${MUT}skipped (not available for 32-bit Windows: ffmpeg + ffprobe need 64-bit Windows, so video thumbnails and media details are off)$RST"
                }
                elseif ($wantFf) {
                    $ffUpdSrc = [string]$State.ff.src
                    if ($needFf) {
                        Step 4 'ffmpeg + ffprobe (required)' 'github.com/GyanD/codexffmpeg, github.com/BtbN/FFmpeg-Builds or www.gyan.dev (official stable builds only)' "$Tmp, then $FfDir"
                        Install-Ffmpeg '' $false $false
                        P "  $GRN$CHK$RST ${MUT}ffmpeg + ffprobe installed to $FfDir$RST"
                    }
                    else {
                        Step 4 'ffmpeg + ffprobe (stable update)' 'the same maker as your current build' "$Tmp, then $FfDir"
                        if (Invoke-Optional 'ffmpeg + ffprobe update' { Install-Ffmpeg $ffUpdSrc $true $true } 'Leo keeps working with the ffmpeg + ffprobe you have now. You will be asked again next time.') {
                            P "  $GRN$CHK$RST ${MUT}ffmpeg + ffprobe updated in $FfDir$RST"
                        }
                        else {
                            P ''; P "  ${MUT}ffmpeg + ffprobe update skipped.$RST"
                        }
                    }
                }
                elseif ($State.ff.state -eq 'ok') {
                    Step-Ok 4 'ffmpeg + ffprobe' ($State.ff.ver)
                }

                $Final = Get-RuntimeState
                $bad = @()
                if (-not $Final.py.ok) { $bad += ('Python: ' + $Final.py.why[0]) }
                elseif (-not $Final.pip.ok) { $bad += ('pip: ' + $Final.pip.why[0]) }
                elseif (-not $Final.pil.ok) { $bad += ('Pillow: ' + $Final.pil.why[0]) }
                elseif ($FfSupported -and $Final.ff.state -ne 'ok') {
                    $ffWhy = 'ffmpeg.exe or ffprobe.exe is missing'
                    if ($Final.ff.why.Count -gt 0) { $ffWhy = $Final.ff.why[0] }
                    $bad += ('ffmpeg + ffprobe: ' + $ffWhy)
                }
                if ($bad.Count -gt 0) { throw ('Self-check failed - ' + ($bad -join '; ')) }

                Write-Ready $Final
                Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue

                P ''
                P $Rule
                P "  $GRN$BLD$CHK Runtime ready$RST"
                P ''
                Row 'Python'   "$TXT$BLD$($Final.py.ver)$RST"
                Row 'pip'      "$TXT$BLD$($Final.pip.ver)$RST"
                Row 'Pillow'   "$TXT$BLD$($Final.pil.ver)$RST"
                if ($FfSupported) {
                    Row 'ffmpeg'  "$TXT$BLD$($Final.ff.ver)$RST"
                    Row 'ffprobe' "$TXT$BLD$($Final.ff.ver)$RST  ${MUT}(same build)$RST"
                }
                Row 'Location' "$TXT$RT$RST"
                P ''
                P $Rule
                Start-Sleep -Seconds 1
                break runtimeCheck
            }
            catch {
                $err = $_.Exception.Message
                Clear-Partial
                if (-not (Test-Internet)) {
                    $x = @('Everything downloaded so far was deleted.', 'When the internet is back, the download starts again from the beginning.')
                    Show-NoInternet 'Internet connection lost during the download.' $x
                    P ''
                    P "  ${GRN}${CHK} Internet is back.$RST ${MUT}Downloading again from the beginning...$RST"
                    continue
                }
                if ($err -like 'UNAVAILABLE:*' -and $script:Unavail) {
                    $ans = Show-Unavailable
                    $script:Unavail = $null
                    if ($ans -eq 'e') { P ''; exit 4 }
                    P ''
                    continue
                }
                $script:RepairTries++
                P ''
                P "  ${RED}$BLD$CRS Setup problem:$RST ${RED}$err$RST"
                P "  ${MUT}The partly downloaded files were deleted.$RST"
                if ($script:RepairTries -le 1) {
                    P "  ${TXT}Leo will now try to repair itself once more...$RST"
                    Start-Sleep -Seconds 2
                    continue
                }
                Show-Redownload $err
                exit 5
            }
        }
    }
    finally {
        Remove-TmpDir
    }
    $setupStatus.Code = 0
}

function Find-OtherLeo([int]$WaitMs = 1300) {
    $udp = $null
    try {
        $udp = New-Object System.Net.Sockets.UdpClient(0)
        $udp.EnableBroadcast = $true
        $udp.Client.ReceiveTimeout = 250
        $msg = [Text.Encoding]::ASCII.GetBytes('LEO-WHO?')
        $targets = @('127.0.0.1', '255.255.255.255')
        try {
            foreach ($ni in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
                if ($ni.OperationalStatus -ne 'Up') { continue }
                foreach ($ua in $ni.GetIPProperties().UnicastAddresses) {
                    if ($ua.Address.AddressFamily -ne 'InterNetwork' -or -not $ua.IPv4Mask) { continue }
                    $ip = $ua.Address.GetAddressBytes(); $mk = $ua.IPv4Mask.GetAddressBytes()
                    $targets += ((0..3 | ForEach-Object { $ip[$_] -bor (255 -bxor $mk[$_]) }) -join '.')
                }
            }
        }
        catch {}
        foreach ($t in ($targets | Select-Object -Unique)) { try { [void]$udp.Send($msg, $msg.Length, $t, 47801) } catch {} }
        $end = (Get-Date).AddMilliseconds($WaitMs)
        while ((Get-Date) -lt $end) {
            $ep = New-Object System.Net.IPEndPoint([Net.IPAddress]::Any, 0)
            try { $bytes = $udp.Receive([ref]$ep) } catch { continue }
            $txt = [Text.Encoding]::UTF8.GetString($bytes)
            if ($txt.StartsWith('LEO-HERE|')) { return $txt.Split('|') }
        }
    }
    catch {} finally { if ($udp) { try { $udp.Close() } catch {} } }
    return $null
}

function Show-LeoRunning($Info) {
    $e = [char]27
    $amb = "$e[38;2;245;166;35m"; $gld = "$e[38;2;255;200;87m"; $lne = "$e[38;2;120;84;20m"
    $txt = "$e[38;2;236;236;236m"; $mut = "$e[38;2;140;140;140m"; $red = "$e[38;2;248;113;113m"; $b = "$e[1m"; $r = "$e[0m"
    try { $w = [Math]::Max(20, [Math]::Min(75, $Host.UI.RawUI.WindowSize.Width - 4)) } catch { $w = 70 }
    $rule = "  $lne" + ([string][char]0x2500 * $w) + $r
    $dot = [char]0x00B7; $dia = [char]0x25C6; $crs = [char]0x2717
    $here = $true; $url = ''; $name = ''
    if ($Info -and $Info.Count -ge 4) {
        $here = ($Info[2] -eq '127.0.0.1' -or $Info[1] -eq $env:COMPUTERNAME)
        $name = "$($Info[1]) ($($Info[2]))"
        $url = $(if ($here) { "http://localhost:$($Info[3])" } else { "http://$($Info[2]):$($Info[3])" })
    }
    Write-Host ''
    Write-Host $rule
    Write-Host "  $gld$b" -NoNewline; Write-Host "Project Leo  $dot  Already running$r"
    Write-Host $rule
    Write-Host ''
    if ($here) { Write-Host "  $red$b$crs Leo is already running on this PC$r" }
    else { Write-Host "  $red$b$crs Leo is already running on this network$r" }
    Write-Host "  ${mut}Only one Leo can run at a time. This copy was stopped before any setup.$r"
    Write-Host ''
    if ($url) {
        if (-not $here) { Write-Host "  $amb$dia$r  ${mut}Running on  $r$txt$name$r" }
        Write-Host "  $amb$dia$r  ${mut}Open it at   $r$txt$b$url$r"
    }
    else {
        Write-Host "  $amb$dia$r  ${mut}Status       $r${txt}The other Leo is still starting. Use its window.$r"
    }
    Write-Host ''
    Write-Host "  ${mut}To start this copy instead, close the other Leo window first,$r"
    Write-Host "  ${mut}then run ${txt}Start-Leo.bat${mut} again.$r"
    Write-Host ''
    Write-Host "  ${mut}Press any key to close this window...$r" -NoNewline
    try { [void][Console]::ReadKey($true) } catch {}
    Write-Host ''
}

if ($LaunchServer) {
    $oneLeo = $null; $oneLeoNew = $false; $blocked = $false
    try {
        $oneLeo = [Threading.Mutex]::new($true, 'Global\ProjectLeo-OneLeo', [ref]$oneLeoNew)
        if (-not $oneLeoNew) { $blocked = $true }
    }
    catch [UnauthorizedAccessException] {
        $blocked = $true
    }
    catch { }
    $other = Find-OtherLeo $(if ($blocked) { 600 } else { 1300 })
    if ($blocked -or ($other -and $other.Count -ge 4)) {
        Show-LeoRunning $other
        exit 7
    }
}

try {
    $name, $legacyName = Get-InstallationMutexNames (Split-Path $PSScriptRoot -Parent)
    if ($legacyName -ne $name) {
        $oldOwner = $null
        if ([Threading.Mutex]::TryOpenExisting($legacyName, [Security.AccessControl.MutexRights]::Synchronize, [ref]$oldOwner)) {
            $oldOwner.Dispose()
            Show-LeoRunning $null
            exit 7
        }
    }
    $created = $false
    $owner = [Threading.Mutex]::new($true, $name, [ref]$created)
    $setupOwnsMutex = $created
}
catch {
    Write-Host "  Cannot protect this Leo installation. Close any other Leo window and retry. $($_.Exception.Message)"
    exit 6
}
try {
    if (-not $created) {
        Show-LeoRunning $null
        exit 7
    }
    $setupStatus = @{ Code = 1 }
    . Invoke-LeoRuntimeSetup
    if (-not $LaunchServer) { exit $setupStatus.Code }

    $exe = Join-Path $PSScriptRoot 'runtime\python\python.exe'
    if ($setupStatus.Code -ne 0 -or -not (Test-Path -LiteralPath $exe)) {
        Write-Host '  Automatic setup did not finish. Trying Python already installed on this PC...'
        try { $exe = (& python -c 'import sys;print(sys.executable)').Trim() } catch { $exe = $null }
        if (-not $exe -or -not (Test-Path -LiteralPath $exe)) {
            Write-Host '  Python was not found and automatic setup failed.'
            exit 1
        }
    }
    if ($FfSupported) {
        $ffOk = (Test-Path -LiteralPath $FfExe -PathType Leaf) -and (Test-Path -LiteralPath $FpExe -PathType Leaf) -and ((Get-Item -LiteralPath $FfExe).Length -ge 1MB) -and ((Get-Item -LiteralPath $FpExe).Length -ge 1MB)
        if (-not $ffOk) {
            Write-Host '  ffmpeg.exe and ffprobe.exe are required but missing in core\runtime\ffmpeg.'
            Write-Host '  Leo will not start without them. Run Start-Leo.bat again with internet on, so they can be downloaded.'
            exit 1
        }
    }
    Write-Host '  Checking firewall permission...'
    $fwOk = $false
    try {
        $fe = [IO.Path]::GetFullPath($exe)
        $sha = [Security.Cryptography.SHA1]::Create()
        $fh = (($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($fe.ToLower())) | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 8)
        $null = & "$env:SystemRoot\System32\netsh.exe" advfirewall firewall show rule "name=Project Leo [$fh]" 2>&1
        if ($LASTEXITCODE -eq 0) {
            $fwOk = $true
            try { Set-Content -Path (Join-Path $RT 'fw_ok.txt') -Value $fe -Encoding ASCII } catch {}
        }
    }
    catch { $fwOk = $false }
    if (-not $fwOk) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'firewall_rule.ps1') -Exe $exe
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    $owner.ReleaseMutex()
    $setupOwnsMutex = $false
    & $exe (Join-Path $PSScriptRoot 'server.py') --startup-owner $owner.SafeWaitHandle.DangerousGetHandle().ToInt64()
    exit $LASTEXITCODE
}
finally {
    try { if ($setupOwnsMutex) { $owner.ReleaseMutex() } } finally { $owner.Dispose() }
}