"""Fails if any file imports an icon from "lucide-react" that apple-icons.tsx lacks."""
import pathlib, re, sys
root = pathlib.Path(__file__).resolve().parent.parent
names = set()
for f in (root / 'src').rglob('*.ts*'):
    if f.name == 'apple-icons.tsx':
        continue
    for m in re.finditer(r'import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["\']lucide-react["\']', f.read_text(), re.S):
        for n in m.group(1).split(','):
            n = re.sub(r'^type\s+', '', n.strip()).split(' as ')[0].strip()
            if n and n not in ('LucideIcon', 'LucideProps'):
                names.add(n)
have = set(re.findall(r'export const (\w+)', (root / 'src/components/icons/apple-icons.tsx').read_text()))
missing = sorted(names - have)
if missing:
    sys.exit('Icons missing from apple-icons.tsx (add them to scripts/build-apple-icons.py): ' + ', '.join(missing))
print(f'{len(names)} icons in use, all covered')
