<p align="center">
  <img src="docs/assets/banner.png" alt="Project Leo — Local Network File Manager" width="720">
</p>

<p align="center">
  <a href="https://t.me/ProjectLeoOfficial"><img src="docs/assets/telegram-channel.png" alt="Telegram Channel" height="64"></a>
  <a href="https://t.me/ProjectLeoCommunity"><img src="docs/assets/telegram-community.png" alt="Telegram Community" height="64"></a>
  <a href="https://github.com/subratamalakar/Project-Leo/releases/latest"><img src="docs/assets/download.png" alt="Download Latest Release" height="64"></a>
</p>

---
<p align="center">
  <img src="https://img.shields.io/badge/Python-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python">
  <img src="https://img.shields.io/badge/pip-3775A9?style=for-the-badge&logo=pypi&logoColor=white" alt="pip">
  <img src="https://img.shields.io/badge/Pillow-8B5CF6?style=for-the-badge&logo=python&logoColor=white" alt="Pillow">
  <img src="https://img.shields.io/badge/FFmpeg-007808?style=for-the-badge&logo=ffmpeg&logoColor=white" alt="FFmpeg">
  <img src="https://img.shields.io/badge/FFprobe-006400?style=for-the-badge&logo=ffmpeg&logoColor=white" alt="FFprobe">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black" alt="JavaScript">
  <img src="https://img.shields.io/badge/HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white" alt="HTML5">
  <img src="https://img.shields.io/badge/CSS3-1572B6?style=for-the-badge&logo=css&logoColor=white" alt="CSS3">
  <img src="https://img.shields.io/badge/PowerShell-5391FE?style=for-the-badge&logo=powershell&logoColor=white" alt="PowerShell">
  <img src="https://img.shields.io/badge/Batch-454545?style=for-the-badge" alt="Batch">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/PDF.js-E53935?style=for-the-badge&logo=mozilla&logoColor=white" alt="PDF.js">
  <img src="https://img.shields.io/badge/Bootstrap_Icons-7952B3?style=for-the-badge&logo=bootstrap&logoColor=white" alt="Bootstrap Icons">
  <img src="https://img.shields.io/badge/Syne-151517?style=for-the-badge&logo=googlefonts&logoColor=white" alt="Syne">
  <img src="https://img.shields.io/badge/DM_Mono-151517?style=for-the-badge&logo=googlefonts&logoColor=white" alt="DM Mono">
</p>

---
## What is Project Leo?

**Project Leo** is a free, open-source local network file manager that turns your Windows PC into a personal file server.

Access, transfer, stream and manage your PC files from compatible devices through a web browser over **Wi-Fi, Mobile Hotspot, LAN or Ethernet**.

No cloud storage, subscriptions, online accounts or additional client applications. Once the initial setup is complete, Leo works without an internet connection.

## Screenshots

Explore Project Leo's interface, file manager, media players and other features.

[![Screenshots](https://img.shields.io/badge/Screenshots-Google_Drive-FF9500?style=for-the-badge&logo=googledrive&logoColor=white)](https://drive.google.com/drive/folders/18OTOKDs8Q6qOc3qAraFDr19JdRRri_PS?usp=drive_link)

## Requirements

### Host PC

| Operating System | Supported Architectures |
| :--- | :--- |
| Windows 11 | x64, ARM64 |
| Windows 10 | x64, ARM64 |

- Internet access for initial runtime setup and online updates or repairs.
- Sufficient free disk space for runtime components, cache and file transfers.
- A local network connection for access from other devices.
- No manual installation of Python, Pillow or FFmpeg is required for normal setup.

### Client devices

A compatible modern browser on Android, iOS, iPadOS, Windows, macOS, Linux or a compatible Smart TV. Client devices must be able to reach the host PC over the local network.

## Getting Started

1. Download the [latest release](https://github.com/subratamalakar/Project-Leo/releases/latest).
2. Extract the ZIP archive into a writable folder.
3. Run `Start-Leo.bat` and follow the runtime setup and firewall prompts.
4. Create or retain your local login credentials and select a drive.
5. Open the displayed local address or scan the QR code from your device.

[![Installation Guide](https://img.shields.io/badge/Windows_Installation_Guide-PDF-FF9500?style=for-the-badge&logo=readthedocs&logoColor=white)](https://drive.google.com/file/d/1ZGAHvKArclG6W8gYzi5iYKOjV91CHkj5/view?usp=drive_link)

## Why is it Better Than Other Methods?

Leo is designed for direct access to your PC files rather than repeatedly copying them between devices.

| Feature | Project Leo | USB Transfer | Bluetooth | Cloud Storage |
| :--- | :--- | :--- | :--- | :--- |
| Works without internet after setup | Yes | Yes | Yes | Usually no for remote access |
| No physical cable required | Yes | No | Yes | Yes |
| Browse host files remotely | Yes | Device-dependent | Limited | Uploaded or synced files |
| Stream directly from host | Yes | Device-dependent | Limited | Usually from cloud |
| No cloud storage required | Yes | Yes | Yes | No |
| Transfer speed | **Local network-dependent** | USB version and storage-dependent | Bluetooth version and device-dependent | Internet connection and service-dependent |

**Speed:** Leo transfers files directly over the local network, without uploading them to the cloud. Transfer and streaming speeds depend primarily on local network throughput (Wi-Fi, hotspot or Ethernet), signal quality, storage performance, device capabilities and concurrent activity—not your internet plan. There is no guaranteed fixed transfer speed. Each method has its own advantages.

## Full Feature List

### File Management
- Multi-drive browsing, grid and list views, search and sorting.
- Rename, move, delete and manage multiple files or folders.
- Detailed file, folder and media properties.
- Undo for recent deletions and completed uploads where available.
- Protection against conflicting operations involving active transfers, other viewers and detectable Windows application usage.

### File Transfers
- Upload files and entire folders; download individual files or ZIP archives.
- Dedicated transfer panel with progress and cancellation controls.
- Concurrent uploads and downloads.
- Resumable uploads and prepared ZIP downloads when the transfer remains available.
- Disk-backed ZIP preparation and efficient streaming buffers.

### Video Player
- Browser-based video streaming with seeking, fullscreen, playback speed and aspect-ratio controls.
- Multiple audio tracks, embedded and external subtitles.
- Audio and subtitle synchronization controls and subtitle appearance customization.
- Adaptive subtitle prefetching and coordinated media buffering.
- Temporary local streaming links for compatible external players, including VLC.
- Unsupported audio tracks are identified by the player.

### Music Player
- Folder-based playlists, search by title, artist and album.
- Shuffle, repeat, previous and next track controls.
- Embedded and external album artwork and detailed audio metadata.
- Media controls on supported devices, including lock-screen controls where available.

### Supported Media Formats

**Music and audio**

- MP3 (`.mp3`)
- AAC, including AAC-LC and HE-AAC (`.aac`, `.m4a`, `.m4b`)
- Opus (`.opus`, `.ogg`, `.oga`, `.weba`, `.mka`)
- Ogg Vorbis (`.ogg`, `.oga`, `.weba`, `.mka`)
- Windows Media Audio, supported lossy variants (`.wma`)
- Dolby Digital / AC-3 (`.ac3`, `.mka`)
- FLAC (`.flac`, `.ogg`, `.oga`, `.mka`)
- Apple Lossless / ALAC (`.m4a`, `.alac`, `.mka`)
- Supported integer PCM, including WAV, Broadcast Wave and AIFF (`.wav`, `.wave`, `.bwf`, `.aiff`, `.aif`, `.aifc`, `.caf`, `.mka`)

**Video containers**

- MPEG-4 (`.mp4`, `.m4v`)
- Matroska (`.mkv`)
- WebM (`.webm`)
- QuickTime (`.mov`)
- AVI (`.avi`)
- MPEG Transport Stream (`.ts`, `.m2ts`)
- Windows Media Video (`.wmv`)
- Flash Video (`.flv`)
- MPEG video (`.mpg`, `.mpeg`, `.vob`)
- 3GPP (`.3gp`)
- Ogg video (`.ogv`)

**Movie audio:** Supported lossy tracks include AAC, MP3, Opus, Vorbis, MPEG Layer II, supported WMA variants, Dolby Digital (AC-3), Dolby Digital Plus (E-AC-3) and compatible DTS core profiles. Lossless movie audio requires native browser support.

Leo uses native playback first, compatible audio remuxing where available, and live audio transcoding when needed. Supported lossy audio can be converted to Opus; eligible lossless music can be converted to FLAC up to 24-bit / 192 kHz. Converted surround output supports up to 5.1 channels, with eligible 7.1 sources downmixed to 5.1.

**Video is never transcoded.** The extensions above identify supported audio format candidates and recognized video containers, not a guarantee that every file will play. Playback depends on the actual codecs, profiles, container, browser, device and runtime capabilities. APE, WavPack, TTA and DSD are not supported for music playback in the current implementation.

> The supported media format list will be expanded in future releases.

### File Viewers
- Image viewer with zoom, panning and rotation.
- PDF reader with page navigation, zoom and rotation.
- Text and source-code previews with adjustable text size.
- Image and video thumbnails, previews and album artwork.

### Network & Performance
- Wi-Fi, mobile hotspot, LAN and Ethernet connectivity.
- Local addresses and QR codes for available network interfaces.
- Built-in network speed test and automatic address detection.
- Adaptive server-side media caching based on available disk space.
- Resource-efficient streaming and concurrent transfers.

### Automatic Windows Setup
- Automatic portable runtime setup, including Python, pip, Pillow, FFmpeg and FFprobe.
- Runtime verification, repair and online update checks.
- Windows Firewall configuration assistance.
- Locally bundled fonts, icons and PDF reader assets for offline operation.

## Security Details

- Persistent local account with salted PBKDF2-HMAC-SHA256 password verification (600,000 iterations).
- Plaintext passwords are not stored.
- Protected HttpOnly, SameSite=Strict session cookies and rate-limited login attempts.
- Account reset revokes existing sessions; active browser sessions are invalidated when the server stops.
- Optional single-folder sharing, local-only mode and custom port configuration.
- Temporary external-player links should only be shared with intended recipients.

> [!IMPORTANT]
> Project Leo uses local HTTP by default. Authentication does not encrypt network traffic. Use trusted networks and do not expose the server directly to the public internet through port forwarding or public tunnels.

## Built With

| Technology | Purpose |
| :--- | :--- |
| Python | HTTP server, authentication, file operations and streaming |
| FFmpeg / FFprobe | Media inspection, audio processing and video thumbnails |
| Pillow | Image processing and artwork |
| PowerShell / Batch | Windows setup, runtime management and launcher |
| HTML / CSS / Vanilla JavaScript | Responsive browser interface and media players |
| PDF.js | PDF rendering |
| Bootstrap Icons / Syne / DM Mono | Locally bundled icons and typography |

## License

Project Leo is released under the [MIT License](LICENSE). Third-party components remain subject to their respective licenses.

## Contributing

Contributions are welcome, whether you are reporting a bug, suggesting a feature, improving documentation or contributing code.

- [Report a bug or suggest a feature](https://github.com/subratamalakar/Project-Leo/issues).
- Fork the repository, create a branch and submit a [pull request](https://github.com/subratamalakar/Project-Leo/pulls).
- Include clear reproduction steps, relevant environment details and test results when reporting issues or submitting fixes.
- Join the [Telegram Community](https://t.me/ProjectLeoCommunity) for discussion and support, and follow the [Official Channel](https://t.me/ProjectLeoOfficial) for updates.

---

<p align="center">
  <em>Made with ❤️ — <a href="https://github.com/subratamalakar">Subrata Malakar</a></em>
</p>
