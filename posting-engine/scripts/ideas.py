"""Shared ideas that still need their video idea written.

  python scripts/ideas.py list                 the ones nobody looked at yet, newest first
  python scripts/ideas.py set ID result.json   {"topic", "points": [..], "title", "author", "thumbnail"}; all but topic optional
"""
import io, json, os, shutil, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def sql(text):
    with tempfile.NamedTemporaryFile('w', suffix='.sql', delete=False, encoding='utf-8') as f: f.write(text)
    try:
        # A file never returns rows, a command can't hold a picture
        how = ['--command', text] if text.startswith('SELECT') else ['--file', f.name, '--yes']
        r = subprocess.run([shutil.which('npx'), 'wrangler', 'd1', 'execute', 'diez-posting', '--remote', '--json', *how], cwd=ROOT, capture_output=True, text=True, encoding='utf-8')
        if r.returncode: sys.exit(r.stdout[-800:] + r.stderr[-800:])
        return json.loads(r.stdout[r.stdout.index('['):])[0].get('results', [])
    finally: os.unlink(f.name)

q = lambda s: 'NULL' if not s else "'" + str(s).replace('\0', '').replace("'", "''") + "'"

def cover(url):
    from PIL import Image
    if not url.startswith('https://'): return None
    data = urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=20).read(8_000_000)
    im = Image.open(io.BytesIO(data)).convert('RGB'); im.thumbnail((270, 480)); out = io.BytesIO(); im.save(out, 'JPEG', quality=72)
    return out.getvalue() if len(out.getvalue()) < 45_000 else None

if sys.argv[1:] == ['list']:
    for r in sql("SELECT id, source, link, title, note FROM ideas WHERE looked_at IS NULL AND done_at IS NULL AND source IN ('Instagram', 'TikTok', 'YouTube') ORDER BY at DESC LIMIT 50"): print(json.dumps(r, ensure_ascii=False))
elif len(sys.argv) == 4 and sys.argv[1] == 'set':
    d = json.load(open(sys.argv[3], encoding='utf-8')); pic = None
    try: pic = cover(d.get('thumbnail') or '')
    except Exception as e: print('no cover:', e)
    # A topic typed in the app stays
    sql(f"UPDATE ideas SET topic = COALESCE(topic, {q(d['topic'][:120])}), points = {q(chr(10).join(d.get('points', []))[:1500])}, title = COALESCE(title, {q((d.get('title') or '')[:300])}), "
        f"author = COALESCE(author, {q((d.get('author') or '')[:100])}), looked_at = {int(time.time() * 1000)}{f', cover = X' + chr(39) + pic.hex() + chr(39) + ', cover_type = ' + q('image/jpeg') if pic else ''} WHERE id = {q(sys.argv[2])};")
    print('saved')
else: sys.exit(__doc__)
