"""Static check of another Project Zomboid mod: what it patches, what it could clash with, whether its jar was approved.

  modcheck.py <Workshop id | mod folder | jar> [our.jar]
  modcheck.py --patches <Workshop id | mod folder | jar>    the ZombieBuddy patches as JSON
  modcheck.py --lua <Workshop id | mod folder | jar>        the Lua functions its jars add (@LuaMethod), as JSON

Reads the class files itself (any Java version; nothing is run or unpacked). A quick scan, not a security review.
"""
import glob, hashlib, json, os, re, struct, sys, zipfile

WORKSHOP = os.environ.get('PZ_WORKSHOP', 'C:/Program Files (x86)/Steam/steamapps/workshop/content/108600')
PATCH = re.compile(r'zombie_?buddy/(\w+/)*Patch;$')
RISKY = [('network', r'^java/(net|nio/channels/.*Socket|rmi)|^javax/net'), ('starts programs', r'^java/lang/Process'),
         ('writes or deletes files', r'^java/io/(File(OutputStream|Writer)|RandomAccessFile)|^java/nio/file/Files\.(write|new.*Out|delete|move|copy|create)|^java/io/File\.(delete|renameTo)'),
         ('loads native code', r'^java/lang/(System|Runtime)\.load'), ('starts programs', r'^java/lang/Runtime\.exec'),
         ('defines classes', r'defineClass|^java/net/URLClassLoader'), ('reads the environment', r'^java/lang/System\.getenv'),
         ('clipboard or input', r'^java/awt/(Toolkit|Robot)|^java/awt/datatransfer')]


class Cls:
    def __init__(self, b):
        self.b, self.p = b, 8
        self.cp = cp = {}
        n, i = self.u2(), 1
        while i < n:
            t = self.u1()
            if t == 1:
                l = self.u2(); cp[i] = b[self.p:self.p + l].decode('utf-8', 'replace'); self.p += l
            elif t in (7, 8, 16, 19, 20): cp[i] = (t, self.u2())
            elif t in (9, 10, 11, 12, 17, 18): cp[i] = (t, self.u2(), self.u2())
            elif t in (3, 4): cp[i] = struct.unpack('>i' if t == 3 else '>f', b[self.p:self.p + 4])[0]; self.p += 4
            elif t in (5, 6): self.p += 8; i += 1
            elif t == 15: self.p += 3
            else: raise ValueError('constant tag %d' % t)
            i += 1
        self.p += 2
        self.name = cp[cp[self.u2()][1]]
        self.p += 2
        n = self.u2()
        self.p += 2 * n
        self.advice, self.patches, self.lua = set(), [], []
        for _ in range(2):  # fields, methods
            for _ in range(self.u2()):
                self.p += 2
                member = cp[self.u2()]
                self.p += 2
                for a in self.attrs():
                    if a[0].endswith('/LuaMethod;'): self.lua.append(a[1].get('name') or member)
                    m = re.search(r'Patch\$(OnEnter|OnExit|RuntimeType)', a[0])
                    if m: self.advice.add(m.group(1) + (' may skip' if a[1].get('skipOn') else ''))
        for d, v in self.attrs():
            if PATCH.search(d): self.patches.append(v)

    def u1(self): self.p += 1; return self.b[self.p - 1]
    def u2(self): self.p += 2; return struct.unpack('>H', self.b[self.p - 2:self.p])[0]
    def u4(self): self.p += 4; return struct.unpack('>I', self.b[self.p - 4:self.p])[0]

    def attrs(self):
        out = []
        for _ in range(self.u2()):
            name, l = self.cp[self.u2()], self.u4()
            end = self.p + l
            if name in ('RuntimeVisibleAnnotations', 'RuntimeInvisibleAnnotations'):
                out += [self.annotation() for _ in range(self.u2())]
            self.p = end
        return out

    def annotation(self):
        d = self.cp[self.u2()]
        return d, {self.cp[self.u2()]: self.value() for _ in range(self.u2())}

    def value(self):
        t = chr(self.u1())
        if t == 'e': self.u2(); return self.cp[self.u2()]
        if t == '@': return self.annotation()
        if t == '[': return [self.value() for _ in range(self.u2())]
        return self.cp[self.u2()]

    def refs(self):
        for v in self.cp.values():
            if isinstance(v, tuple) and v[0] == 7: yield self.cp[v[1]]
            if isinstance(v, tuple) and v[0] in (10, 11):
                yield self.cp[self.cp[v[1]][1]] + '.' + self.cp[self.cp[v[2]][1]]


def scan(jar):
    patches, risky, classes, bad = {}, {}, set(), 0
    with zipfile.ZipFile(jar) as z:
        for n in z.namelist():
            if n.lower().endswith(('.dll', '.so', '.dylib', '.exe', '.jar')): risky.setdefault('carries ' + n[-4:], set()).add(n)
            if not n.endswith('.class'): continue
            try: c = Cls(z.read(n))
            except Exception: bad += 1; continue
            classes.add(c.name)
            for v in c.patches:
                patches.setdefault((v.get('className', '?'), v.get('methodName', '?')), []).append(
                    c.name.rsplit('/', 1)[-1] + ' (' + ', '.join(sorted(c.advice)) + ')')
            for r in set(c.refs()):
                for what, rx in RISKY:
                    if re.search(rx, r): risky.setdefault(what, set()).add(r)
    return patches, risky, classes, bad


def lua_functions(jar):
    with zipfile.ZipFile(jar) as z:
        for n in z.namelist():
            if n.endswith('.class'):
                try: yield from Cls(z.read(n)).lua
                except Exception: pass


def approval(jar):
    h = hashlib.sha256(open(jar, 'rb').read()).hexdigest()
    try: mods = json.load(open(os.path.expanduser('~/.zombie_buddy/mod_approvals.json'), encoding='utf-8'))['mods']
    except Exception as e: return 'unknown (%s)' % e
    for m in mods:
        if m.get('jar_hash') == h: return 'approved' if m.get('decision') else 'REFUSED by the user'
    return 'no decision for this jar: ZombieBuddy may ask at start-up; the user answers'


def main():
    if len(sys.argv) < 2: sys.exit(__doc__)
    as_json = sys.argv[1] if sys.argv[1] in ('--patches', '--lua') else None
    if as_json: del sys.argv[1]
    what = sys.argv[1]
    if what.isdigit(): what = os.path.join(WORKSHOP, what)
    if not os.path.exists(what): sys.exit('not found: ' + what)
    if as_json:
        jars = glob.glob(glob.escape(what) + '/**/*.jar', recursive=True) if os.path.isdir(what) else [what]
        if as_json == '--lua':
            print(json.dumps(sorted({n for j in jars for n in lua_functions(j)})))
            return
        print(json.dumps([{'jar': j, 'className': c, 'methodName': m, 'by': v} for j in jars for (c, m), v in sorted(scan(j)[0].items())]))
        return
    if os.path.isdir(what):
        files = [f for f in glob.glob(glob.escape(what) + '/**/*', recursive=True) if os.path.isfile(f)]
        for f in files:
            if os.path.basename(f).lower() == 'mod.info':
                print('\n' + f.replace('\\', '/'))
                for l in open(f, encoding='utf-8', errors='replace'):
                    if re.match(r'\s*(id|name|modversion|versionMin|versionMax|require|incompatible|loadMod\w+|javaJarFile|javaPkgName)\s*=', l): print('  ' + l.strip())
        jars = [f for f in files if f.lower().endswith('.jar')]
        rel = sorted({re.sub(r'.*?[\\/]media[\\/]', 'media/', f).replace('\\', '/') for f in files if re.search(r'[\\/]media[\\/]', f)})
        print('files: %d, lua %d, scripts %d, shaders %d' % (len(files), sum(r.endswith('.lua') for r in rel),
              sum(r.startswith('media/scripts') for r in rel), sum(r.endswith(('.frag', '.vert')) for r in rel)))
        game = os.path.normpath(os.path.join(WORKSHOP, '../../../common/ProjectZomboid'))
        over = [r for r in rel if '/Translate/' not in r and os.path.isfile(os.path.join(game, r))]
        if over: print('replaces game files: ' + ', '.join(over[:20]) + (' ... %d' % len(over) if len(over) > 20 else ''))
    else: jars = [what]
    ours = scan(sys.argv[2])[0] if len(sys.argv) > 2 else None
    for j in jars:
        patches, risky, classes, bad = scan(j)
        print('\n%s\n  %d classes%s; approval: %s' % (j.replace('\\', '/'), len(classes), ', %d unreadable' % bad if bad else '', approval(j)))
        replaced = sorted(c for c in classes if c.startswith('zombie/'))
        if replaced: print('  CONTAINS GAME CLASSES: ' + ', '.join(replaced[:20]))
        for k in sorted(risky): print('  %s: %s' % (k, ', '.join(sorted(risky[k])[:8])))
        print('  patched methods: %d (by %d patch classes)' % (len(patches), sum(map(len, patches.values()))))
        if ours is None:
            for (c, m), v in sorted(patches.items()): print('    %s.%s  <- %s' % (c, m, ', '.join(v)))
        else:
            same = sorted(set(ours) & set(patches))
            print('  ours: %d; same method: %s' % (len(ours), ', '.join('%s.%s' % s for s in same) or 'none'))
            for c in sorted({c for c, _ in ours} & {c for c, _ in patches}):
                print('  same class %s: theirs %s' % (c, ', '.join(sorted(m for k, m in patches if k == c))))
    if not jars: print('no jar: Lua / assets only')


main()
