import json,sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
import math
f=TTFont('/usr/share/fonts/opentype/inter/InterDisplay-Black.otf')
gs=f.getGlyphSet(); cmap=f.getBestCmap(); upm=f['head'].unitsPerEm
J=[[0,0],[.5,-.8],[-.3,.6],[.4,.3],[-.4,-.6],[.2,.7]]
def word(s,size=40,ls=5,scx=.84):
    k=size/upm
    advs=[gs[cmap[ord(c)]].width*k+ls for c in s]
    total=sum(advs)
    x=-total/2; out=[]; dy=0
    for i,c in enumerate(s):
        g=gs[cmap[ord(c)]]
        dy+=J[i%6][1]; rot=math.radians(J[i%6][0])
        # glyph: scale k, flip y, rotate around glyph origin, translate to (x,dy)
        ca,sa=math.cos(rot),math.sin(rot)
        # T = translate(x,dy) * rotate * scale(k,-k)
        a,b,c2,d=ca*k, sa*k, sa*k, -ca*k  # [a c e; b d f] for scale(k,-k) then rotate
        # rotate matrix [ca -sa; sa ca] times diag(k,-k) = [ca*k, sa*k; sa*k, -ca*k]
        pen=SVGPathPen(gs)
        tp=TransformPen(pen,(ca*k, sa*k, sa*k, -ca*k, x, dy))
        g.draw(tp); out.append(pen.getCommands()); x+=advs[i]
    return ' '.join(out)
print(json.dumps({'MY':word('MY'),'LOG':word('LOG')}))
