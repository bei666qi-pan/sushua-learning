"""Prefer standard CDN URLs from the provider's own response; never rewrite hosts."""
from copy import deepcopy
from urllib.parse import urlsplit
from math import isfinite

def select_subtitle(info):
    """Prefer a source-language track, never an unrelated translation over it."""
    manual = info.get('subtitles') or {}
    automatic = info.get('automatic_captions') or {}
    language = str(info.get('language') or '').lower().replace('_', '-')
    def matches(key):
        key = key.lower().replace('_', '-')
        return key == language or key.startswith(language + '-') or language.startswith(key + '-')
    def usable(tracks, keys):
        return next((item for key in keys for item in tracks[key] if item.get('ext') in ('vtt', 'json3', 'json') and item.get('url')), None)
    if language:
        for tracks in (manual, automatic):
            selected = usable(tracks, sorted((key for key in tracks if matches(key)), key=lambda key: ('-orig' not in key, key)))
            if selected:
                return selected
        return None
    original = [key for key in automatic if key.endswith('-orig')]
    if original:
        selected = usable(automatic, sorted(original))
        if selected:
            return selected
    tracks = manual or automatic
    return usable(tracks, sorted(tracks, key=lambda key: (not key.startswith('zh'), not key.startswith('en'), key)))

def select_speech_audio(formats):
    """Keep the provider's track; choose >=64 kbps rather than re-encoding it."""
    candidates = [f for f in formats if f.get('vcodec') == 'none' and f.get('ext') == 'm4a' and f.get('protocol') in ('http', 'https') and f.get('url')]
    def rate(fmt):
        value = fmt.get('abr') or fmt.get('tbr')
        return value if isinstance(value, (int, float)) and isfinite(value) and value > 0 else 0
    suitable = [f for f in candidates if rate(f) >= 64]
    return min(suitable, key=rate) if suitable else next(iter(reversed(candidates)), None)

def audio_urls(audio):
    candidates = [audio.get('baseUrl') or audio.get('base_url')] + (audio.get('backupUrl') or audio.get('backup_url') or [])
    urls = []
    for url in candidates:
        if not isinstance(url, str):
            continue
        try:
            parsed = urlsplit(url)
            if parsed.scheme in ('http', 'https') and parsed.hostname and parsed.port in (None, 80, 443) and not parsed.username and not parsed.password and url not in urls:
                urls.append(url)
        except ValueError:
            continue
    secure = [url for url in urls if urlsplit(url).scheme == 'https']
    return (secure or urls)[:3]

def standard_audio_urls(play_info):
    result = deepcopy(play_info)
    for audio in result.get('dash', {}).get('audio') or []:
        urls = audio_urls(audio)
        if urls:
            audio['baseUrl'] = audio['base_url'] = urls[0]
    return result

def extract_audio_formats(play_info, extract):
    adapted = standard_audio_urls(play_info)
    backups = {audio.get('baseUrl'): audio_urls(audio)[1:] for audio in adapted.get('dash', {}).get('audio') or []}
    formats = extract(adapted)
    for fmt in formats:
        if fmt.get('vcodec') == 'none' and fmt.get('url') in backups:
            fmt['backup_urls'] = backups[fmt['url']]
    return formats
