"""
光の計算係（局長の PC の中だけで動く）。画面の「光を計算する」から依頼を受け取り、Blender で計算して返す。

  python light_server.py            （Blender が入っていれば自動で見つける。pip の bpy が入った python でもよい）
  ダブルクリックで動かすとき: start-light.bat

- この PC の中（127.0.0.1）からしかつながらない。インターネットには何も送らない
- 受け付けるのは、このツールの画面（公開先・開発用）からの依頼だけ。動かすのは、同じフォルダの決まった計算だけ
- 依頼と結果は一時フォルダに置き、次の依頼で消す
"""
import glob, json, os, re, shutil, struct, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get('LIGHT_PORT', '8790'))
LIMIT = 300 * 1024 * 1024
ORIGIN = re.compile(r'^(https://madori-presentation(-[a-z0-9-]+-masahiro20nk-7862s-projects)?\.vercel\.app|http://(localhost|127\.0\.0\.1)(:\d+)?)$')
KINDS = {'light': ('bake_light.py', '.light', 'application/octet-stream'), 'shot': ('hero_shot.py', '.shot', 'application/octet-stream')}

def engine():
    """Blender の呼び方: 環境変数 → インストール先 → この python の bpy"""
    exe = os.environ.get('BLENDER')
    if not exe:
        found = sorted(glob.glob(os.path.join(os.environ.get('ProgramFiles', r'C:\Program Files'), 'Blender Foundation', 'Blender*', 'blender.exe')))
        exe = found[-1] if found else shutil.which('blender')
    if exe: return [exe, '-b', '--factory-startup', '-P'], ['--'], os.path.basename(os.path.dirname(exe)) or 'Blender'
    try:
        import importlib.util
        if importlib.util.find_spec('bpy'): return [sys.executable], [], 'bpy'
    except Exception: pass
    return None, None, None

CMD, SEP, NAME = engine()
job = {'id': '', 'kind': '', 'state': 'idle', 'text': '', 'start': 0.0, 'end': 0.0}
proc = None; folder = None; lock = threading.Lock()

def run(kind, args, me):
    global proc
    script, ext, _ = KINDS[kind]
    out = os.path.join(folder, 'out' + ext)
    cmd = CMD + [os.path.join(HERE, script)] + SEP + [os.path.join(folder, 'in.glb'), os.path.join(folder, 'in.json'), out] + args
    env = {**os.environ, 'PYTHONIOENCODING': 'utf-8', 'CYCLES_DEVICE': os.environ.get('CYCLES_DEVICE', 'GPU')}
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace', env=env)
    with lock: proc = p
    tail = []
    for line in p.stdout:
        line = line.strip()
        if line.startswith('[光]') or line.startswith('[絵]'):
            print(line, flush=True)
            if job['id'] == me: job['text'] = re.sub(r'^\[.\]\s*[\d.]+秒\s*', '', line)
        elif line: tail = (tail + [line])[-12:]
    p.wait()
    if job['id'] != me: return
    job['end'] = time.time()
    if p.returncode == 0 and os.path.exists(out): job['state'] = 'done'
    else: job['state'] = 'failed'; job['text'] = '計算が途中で止まりました'; print('\n'.join(tail), flush=True)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def allowed(self): return bool(ORIGIN.match(self.headers.get('Origin', '')))
    def reply(self, code, body=b'', kind='application/json; charset=utf-8'):
        if isinstance(body, dict): body = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        if self.allowed():
            self.send_header('Access-Control-Allow-Origin', self.headers['Origin']); self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Headers', 'content-type'); self.send_header('Access-Control-Allow-Methods', 'GET, POST, DELETE')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Content-Type', kind); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_OPTIONS(self): self.reply(204 if self.allowed() else 403)
    def do_GET(self):
        if not self.allowed(): return self.reply(403, {'error': 'この画面からは使えません'})
        if self.path == '/ping': return self.reply(200, {'ok': bool(CMD), 'engine': NAME, 'job': {**job, 'seconds': round((job['end'] or time.time()) - job['start'], 1) if job['start'] else 0}})
        m = re.match(r'^/result/(\w+)$', self.path)
        if m and m[1] == job['id'] and job['state'] == 'done':
            _, ext, kind = KINDS[job['kind']]
            return self.reply(200, open(os.path.join(folder, 'out' + ext), 'rb').read(), kind)
        self.reply(404, {'error': '見つかりません'})
    def do_DELETE(self):
        if not self.allowed(): return self.reply(403, {'error': 'この画面からは使えません'})
        stop(); job.update(state='idle', text=''); self.reply(200, {'ok': True})
    def do_POST(self):
        global folder
        if not self.allowed(): return self.reply(403, {'error': 'この画面からは使えません'})
        m = re.match(r'^/run/(light|shot)$', self.path); n = int(self.headers.get('Content-Length', '0'))
        if not m: return self.reply(404, {'error': '見つかりません'})
        if not CMD: return self.reply(503, {'error': 'Blender が見つかりません'})
        if not 8 < n < LIMIT: return self.reply(413, {'error': '依頼が大きすぎます'})
        data = self.rfile.read(n); size = struct.unpack('<I', data[:4])[0]
        try: head = json.loads(data[4:4 + size])
        except Exception: return self.reply(400, {'error': '依頼を読めません'})
        stop()
        if folder: shutil.rmtree(folder, ignore_errors=True)
        folder = tempfile.mkdtemp(prefix='madori-light-')
        open(os.path.join(folder, 'in.glb'), 'wb').write(data[4 + size:])
        json.dump(head['job'], open(os.path.join(folder, 'in.json'), 'w', encoding='utf-8'), ensure_ascii=False)
        n_ = head.get('samples') or os.environ.get('LIGHT_SAMPLES')     # LIGHT_SAMPLES は動作の点検用
        args = [str(int(n_))] if n_ else []
        me = f'{int(time.time() * 1000):x}'
        job.update(id=me, kind=m[1], state='running', text='準備しています', start=time.time(), end=0.0)
        threading.Thread(target=run, args=(m[1], args, me), daemon=True).start()
        self.reply(200, {'id': me})

def stop():
    global proc
    with lock: p, proc = proc, None
    if p and p.poll() is None:
        job['id'] = ''; p.terminate()
        try: p.wait(5)
        except Exception: p.kill()

if __name__ == '__main__':
    print('光の計算係を始めました（この PC の中だけ: http://127.0.0.1:%d）' % PORT)
    print('使う計算ソフト:', NAME or '見つかりません。https://www.blender.org/download/ から Blender を入れて、もう一度始めてください')
    print('終わるときは、この画面を閉じてください', flush=True)
    try: ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
    finally:
        stop()
        if folder: shutil.rmtree(folder, ignore_errors=True)
