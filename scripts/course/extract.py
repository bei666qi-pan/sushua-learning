"""Bounded, credential-free extraction process. Input is supplied by the worker."""
import sys, json, socket, ipaddress, resource, os
resource.setrlimit(resource.RLIMIT_CPU, (90, 90))
resource.setrlimit(resource.RLIMIT_FSIZE, (160 * 1024 * 1024, 160 * 1024 * 1024))
original_resolve = socket.getaddrinfo
original_connect = socket.socket.connect

def public(ip):
    address = ipaddress.ip_address(ip.split('%')[0])
    return address.is_global and not address.is_multicast and not getattr(address, 'ipv4_mapped', None)

def resolve(host, port, *args, **kwargs):
    servers = os.environ.get('COURSE_PUBLIC_DNS_SERVERS', '')
    try:
        ipaddress.ip_address(host)
        numeric = True
    except ValueError:
        numeric = False
    if servers and not numeric:
        import dns.resolver
        resolver = dns.resolver.Resolver(configure=False)
        resolver.nameservers = [s.strip() for s in servers.split(',') if s.strip()]
        result = []
        for answer in resolver.resolve(host, 'A', lifetime=10):
            result.extend(original_resolve(str(answer), port, *args, **kwargs))
    else:
        result = original_resolve(host, port, *args, **kwargs)
    if not result or any(not public(row[4][0]) for row in result):
        raise ValueError('invalid_source_url')
    return result

def connect(self, address):
    # Pin the actual destination, including numeric addresses supplied by libraries.
    addresses = resolve(address[0], address[1], self.family, self.type)
    return original_connect(self, addresses[0][4])
socket.getaddrinfo = resolve
socket.socket.connect = connect

if sys.argv[1] != 'video':
    raise ValueError('source_type_unsupported')

import yt_dlp
from yt_dlp.extractor.bilibili import BilibiliBaseIE
import importlib.util
from pathlib import Path
spec = importlib.util.spec_from_file_location('course_media_formats', Path(__file__).with_name('media_formats.py'))
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)
original_formats = BilibiliBaseIE.extract_formats
BilibiliBaseIE.extract_formats = lambda self, data: adapter.extract_audio_formats(data, lambda adapted: original_formats(self, adapted))
url = sys.stdin.read(2049)
with yt_dlp.YoutubeDL({'quiet': True, 'http_headers': {'User-Agent': 'Sushua/1.0'}, 'no_warnings': True, 'noplaylist': True, 'skip_download': True, 'socket_timeout': 15, 'retries': 0, 'cachedir': False, 'proxy': '', 'extract_flat': False, 'ignore_no_formats_error': True, 'playlistend': 1, 'js_runtimes': {'node': {}}}) as ydl:
    info = ydl.extract_info(url, download=False)
    if info.get('_type') in ('playlist', 'multi_video') or info.get('duration', 0) > 86400:
        raise ValueError('video_duration_exceeded')
    subtitle = adapter.select_subtitle(info)
    audio = adapter.select_speech_audio(info.get('formats', []))
    context = {
        'title': str(info.get('title') or '')[:200],
        'description': str(info.get('description') or '')[:2000],
        'author': str(info.get('uploader') or '')[:100],
        'publishedAt': str(info.get('upload_date') or '')[:16],
        'authorDescription': str(info.get('uploader_description') or '')[:500],
        'tags': [str(tag)[:60] for tag in (info.get('tags') or [])[:20]],
    }
    print(json.dumps({'title': info.get('title'), 'duration': info.get('duration'), 'subtitle': subtitle, 'audio': audio, 'context': context}, ensure_ascii=False))
