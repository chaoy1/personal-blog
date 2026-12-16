"""Rebuild WOFF2 for common UI glyphs using fonttools and brotli."""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[1]
assets = root / "public/assets"
font = TTFont(assets / "wenkai.ttf")
points = set(range(32, 127))
for folder, pattern in [('app','*.tsx'),('components','*.tsx'),('data','*.json'),('lib','*.ts')]:
    for path in (root / folder).rglob(pattern):
        points.update(map(ord, path.read_text(encoding='utf8')))
points.intersection_update(font.getBestCmap())
options = subset.Options()
options.name_IDs = ['*']
builder = subset.Subsetter(options)
builder.populate(unicodes=points)
builder.subset(font)
font.flavor = 'woff2'
font.save(assets / 'wenkai-core.woff2')
ranges=[]
for value in sorted(points):
    if ranges and value==ranges[-1][1]+1:
        ranges[-1][1]=value
    else:
        ranges.append([value,value])
css=root/'public/styles/site-theme.css'
theme=css.read_text(encoding='utf8')
prefix=theme.split(':root {',1)[0].split('}',1)[0]
core=prefix.split('src:')[0]+'src: url("/assets/wenkai-core.woff2") format("woff2");\n  font-weight: 400;\n  font-style: normal;\n  font-display: swap;\n  unicode-range: '
core+=', '.join(f'U+{a:X}-{b:X}' if a!=b else f'U+{a:X}' for a,b in ranges)
css.write_text(prefix+'}\n'+core+';\n}\n\n:root {'+theme.split(':root {',1)[1],encoding='utf8',newline='\n')
