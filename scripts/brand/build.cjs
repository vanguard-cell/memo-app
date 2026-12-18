const fs=require('fs'),path=require('path')
const G=JSON.parse(fs.readFileSync(path.join(__dirname,'glyphs.json'),'utf8'))
const OUT=process.argv[2]
const defs=`<defs>
<filter id="emb" x="-5%" y="-20%" width="110%" height="140%"><feDropShadow dx="0" dy="-.7" stdDeviation=".2" flood-color="#fff" flood-opacity=".35"/><feDropShadow dx="0" dy="1.2" stdDeviation=".6" flood-color="#000" flood-opacity=".45"/></filter>
<filter id="sh" x="-10%" y="-20%" width="120%" height="170%"><feDropShadow dx="0" dy="1" stdDeviation=".8" flood-color="#3a2a1a" flood-opacity=".25"/><feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#3a2a1a" flood-opacity=".12"/></filter>
<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.02 1.6" numOctaves="1" seed="4"/><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .07 0"/><feComposite in2="SourceGraphic" operator="in"/></filter>
<linearGradient id="tn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22457A"/><stop offset="1" stop-color="#1A3763"/></linearGradient>
<linearGradient id="tr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#B8423A"/><stop offset="1" stop-color="#A3342D"/></linearGradient>
<linearGradient id="hl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".10"/><stop offset=".18" stop-color="#fff" stop-opacity="0"/><stop offset=".85" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".10"/></linearGradient>
</defs>`
const L=(w,x,y)=>`<g filter="url(#emb)"><path transform="translate(${x} ${y}) scale(.84 1)" fill="#F3EDE2" d="${G[w]}"/></g>`
const tape=(w,h,fill,grain=true)=>{const d=`M0 0 H${w} L${w-7} ${h/2} L${w} ${h} H0 L7 ${h/2} Z`;return `<path d="${d}" fill="${fill}"/>${grain?`<path d="${d}" fill="${fill}" filter="url(#grain)"/>`:''}<path d="${d}" fill="url(#hl)"/>`}
const logoBody=`<g filter="url(#sh)"><g transform="rotate(-4 80 32)">${tape(146,60,'url(#tn)')}</g></g><g transform="rotate(-4 80 32)">${L('MY',72,43)}</g><g filter="url(#sh)"><g transform="translate(116 7) rotate(2)">${tape(226,60,'url(#tr)')}</g></g><g transform="translate(116 7) rotate(2)">${L('LOG',116,43)}</g>`
const svg=(vb,body,extra='')=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" ${extra}>${defs}${body}</svg>\n`
// 로고 (바탕 투명)
fs.writeFileSync(path.join(OUT,'logo.svg'),svg('-6 -12 356 96',logoBody))
// 아이콘 본체 (120x120, 상아 바탕, 모서리 없음 — 각 기기가 깎는다)
const iconBody=(s=1)=>`<rect width="120" height="120" fill="#F4F0E8"/><g transform="translate(60 60) scale(${s}) translate(-60 -60)"><g filter="url(#sh)"><g transform="translate(-14 30) rotate(-6)">${tape(96,40,'url(#tn)')}</g></g><g transform="translate(-14 30) rotate(-6) scale(.66)">${L('MY',80,43)}</g><g filter="url(#sh)"><g transform="translate(30 60) rotate(3)">${tape(110,40,'url(#tr)')}</g></g><g transform="translate(30 60) rotate(3) scale(.66)">${L('LOG',80,43)}</g></g>`
fs.writeFileSync(path.join(OUT,'icon-src.svg'),svg('0 0 120 120',iconBody(1),'width="120" height="120"'))
fs.writeFileSync(path.join(OUT,'icon-mask-src.svg'),svg('0 0 120 120',iconBody(.8),'width="120" height="120"'))
// 탭 그림 — 글자 없이 두 줄
fs.writeFileSync(path.join(OUT,'favicon.svg'),`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#F4F0E8"/><path d="M-2 7 H24 L22 12 L24 17 H-2Z" fill="#1D3C6B" transform="rotate(-6 12 12)"/><path d="M8 16 H34 V26 H8 L10 21Z" fill="#AC3A32" transform="rotate(3 20 21)"/></svg>\n`)
