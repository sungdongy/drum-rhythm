import sys,json,base64
from playwright.sync_api import sync_playwright
imgs=sys.argv[1:]
with sync_playwright() as p:
    br=p.chromium.launch(executable_path="/usr/bin/google-chrome",args=["--allow-file-access-from-files"])
    pg=br.new_page(); pg.goto("file://"+__import__("os").path.abspath("tools/blank.html")+""); pg.add_script_tag(path="/home/claude/drum-rhythm/omr.js")
    for img in imgs:
        r=pg.evaluate("""async(u)=>{const im=new Image();im.src=u;await im.decode();const R=OMR.analyze(im);
         const c=document.createElement('canvas');c.width=R.W;c.height=R.H;const g=c.getContext('2d');g.drawImage(R.canvas,0,0);
         for(const st of R.staves){const t=st.lines[0],b=st.lines[4];g.strokeStyle='rgba(0,180,0,.8)';g.lineWidth=2;for(let i=0;i<5;i++){g.beginPath();for(let x=st.x0;x<=st.x1;x+=4){x==st.x0?g.moveTo(x,st.Y[i][x]):g.lineTo(x,st.Y[i][x])}g.stroke()}
           for(const bar of st.bars){g.fillStyle='rgba(0,0,255,.6)';g.fillRect(bar.x0-2,st.Y[0][Math.round(bar.x0)]-30,4,st.Y[4][Math.round(bar.x0)]-st.Y[0][Math.round(bar.x0)]+60);
             for(const x of bar.notes){g.fillStyle='rgba(255,0,0,.7)';g.beginPath();g.arc(x,st.Y[4][Math.round(x)]+2.6*st.s,6,0,7);g.fill()}}}
         return {url:c.toDataURL('image/jpeg',.8),angle:R.angle,ms:R.ms,staves:R.staves.map(s=>({y:Math.round(s.lines[0]),s:+s.s.toFixed(1),x0:Math.round(s.x0),x1:Math.round(s.x1),bars:s.bars.length,notes:s.bars.map(b=>b.notes.length),grid:s.bars.map(b=>OMR.gridOnsets(b))}))}}""","file://"+img)
        out=img.replace('.jpg','_viz.jpg'); open(out,'wb').write(base64.b64decode(r.pop('url').split(',')[1]))
        print(img.split('/')[-1], 'angle',r['angle'],'ms',r['ms'])
        for s in r['staves']: print('  ',s['y'],s['s'],s['x0'],s['x1'],'bars',s['bars'],'notes',s['notes'])
        json.dump(r,open(img+'.json','w'))
    br.close()
