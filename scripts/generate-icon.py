"""Render Orbis' own geometric SVG mark into PNG/ICO without imaging dependencies."""
import math, os, struct, zlib

def render(size):
    pixels = bytearray()
    for y in range(size):
        pixels.append(0)
        for x in range(size):
            sums = [0., 0., 0., 0.]
            for sy in (0.25, 0.75):
                for sx in (0.25, 0.75):
                    px, py = (x+sx)*128/size, (y+sy)*128/size
                    qx, qy = abs(px-64)-34, abs(py-64)-34
                    inside = math.hypot(max(qx,0),max(qy,0))+min(max(qx,qy),0) <= 30
                    color = (18,18,22,255) if inside else (0,0,0,0)
                    for angle in (-38,38):
                        a=math.radians(angle); dx,dy=px-64,py-64
                        u,v=dx*math.cos(a)+dy*math.sin(a),-dx*math.sin(a)+dy*math.cos(a)
                        if (u/42.5)**2+(v/26.5)**2 <=1 and (u/35.5)**2+(v/19.5)**2>=1:
                            color=(244,244,246,255)
                    if math.hypot(px-64,py-64)<=8: color=(255,104,104,255)
                    if math.hypot(px-98,py-41)<=7: color=(255,104,104,255)
                    for c in range(4): sums[c]+=color[c]/4
            pixels.extend(round(c) for c in sums)
    def chunk(tag,data): return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',size,size,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(bytes(pixels),9))+chunk(b'IEND',b'')

os.makedirs('build',exist_ok=True)
with open('build/icon.png','wb') as f: f.write(render(512))
images=[(s,render(s)) for s in (16,32,48,64,128,256)]
offset=6+16*len(images)
directory=bytearray(struct.pack('<HHH',0,1,len(images)))
for size,data in images:
    directory.extend(struct.pack('<BBBBHHII',size%256,size%256,0,0,1,32,len(data),offset)); offset+=len(data)
with open('build/icon.ico','wb') as f: f.write(directory+b''.join(data for _,data in images))
print('Created build/icon.png and build/icon.ico')
