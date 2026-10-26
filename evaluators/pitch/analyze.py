# Adapted from the user-supplied analyze.py; target-independent YIN and harmonic correction retained.
import pathlib,json,subprocess,math,collections,numpy as np
root=pathlib.Path(__file__).resolve().parent
sr=16000;window=2048;maxlag=int(sr/50);minlag=int(sr/1200)
names=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']
def decode(path, end):
 raw=subprocess.check_output([__import__('os').environ.get('PITCH_FFMPEG','ffmpeg'),'-v','error','-nostdin','-i',str(path),'-t',str(end+.2),'-vn','-ac','1','-ar',str(sr),'-f','f32le','-'], timeout=60)
 return np.frombuffer(raw,dtype='<f4').astype(float)
def pitch(y):
 y=y-np.mean(y);prefix=y[:window];nfft=8192
 corr=np.fft.irfft(np.conj(np.fft.rfft(prefix,nfft))*np.fft.rfft(y,nfft),nfft)[:maxlag+1]
 energy=np.r_[0,np.cumsum(y*y)];diff=np.maximum(0,np.sum(prefix*prefix)+energy[window:window+maxlag+1]-energy[:maxlag+1]-2*corr)
 cmnd=np.ones(maxlag+1);cmnd[1:]=diff[1:]*np.arange(1,maxlag+1)/(np.cumsum(diff[1:])+1e-20)
 k=None
 for lag in range(minlag,maxlag):
  if cmnd[lag]<.12:
   k=lag
   while k<maxlag-1 and cmnd[k+1]<cmnd[k]:k+=1
   break
 if k is None:k=minlag+int(np.argmin(cmnd[minlag:maxlag]))
 a,b,c=cmnd[k-1:k+2];shift=.5*(a-c)/(a-2*b+c) if a-2*b+c else 0
 # A weak fundamental and loud second harmonic can make the first YIN dip
 # an octave high. Accept the longer period only with a much better dip AND
 # two audible odd harmonics of that longer period, independent of target.
 doubled=round(2*(k+shift))
 if doubled+2<maxlag:
  lo=max(k+2,doubled-2);hi=min(maxlag,doubled+3);q=lo+int(np.argmin(cmnd[lo:hi]))
  if cmnd[q]<cmnd[k]*.65 and cmnd[k]-cmnd[q]>.015:
   aa,bb,cc=cmnd[q-1:q+2];ss=.5*(aa-cc)/(aa-2*bb+cc) if aa-2*bb+cc else 0
   lower=sr/(q+ss);mag=abs(np.fft.rfft(prefix*np.hanning(window),16384));freq=np.fft.rfftfreq(16384,1/sr);peak=float(mag.max());odds=0
   for harmonic in [1,3,5]:
    center=lower*harmonic;band=max(8,center*.018);indices=np.where(abs(freq-center)<=band)[0]
    if not len(indices):continue
    strength=float(mag[indices].max());ring=mag[(abs(freq-center)>band*1.5)&(abs(freq-center)<max(45,lower*.3))];floor=float(np.median(ring)) if len(ring) else peak
    if strength>peak*.02 and strength>floor*5:odds+=1
   if odds>=2:k=q;shift=ss
 return sr/(k+shift),float(1-cmnd[k])
def label(midi):
 n=round(midi);return names[n%12]+str(n//12-1)

def analyze(config):
 x=decode(config['path'], config['end']); start=config['start']; end=config['end']; target=config['targetMidi']
 frames=[]; chunks=[]
 for t in np.arange(start,end+.00001,.025):
  pos=max(0,int(t*sr)-window//2); y=x[pos:pos+window+maxlag+1]
  if len(y)!=window+maxlag+1:continue
  chunks.append((float(t),y,float(np.sqrt(np.mean(y[:window]**2)))))
 threshold=max(.002,max((c[2] for c in chunks),default=0)*.08)
 for t,y,rms in chunks:
  if rms<threshold:continue
  hz,confidence=pitch(y)
  if confidence<.8 or not math.isfinite(hz) or hz<=0:continue
  midi=69+12*math.log2(hz/440)
  frames.append({'time':round(t,3),'hz':round(hz,3),'midi':midi,'note':label(midi),'confidence':round(confidence,4),'rms':round(rms,5)})
 expected=math.floor((end-start)/.025+.0001)+1
 coverage=100*len(frames)/expected
 result={'status':'inconclusive','voicedFrames':len(frames),'expectedFrames':expected,'voicedCoveragePercent':round(coverage,1),'settings':{k:v for k,v in config.items() if k!='path'}}
 if not frames:
  return {**result,'reason':'No reliable sustained voiced frames','frames':[]}
 hz=float(np.median([f['hz'] for f in frames])); midi=69+12*math.log2(hz/440)
 cents=100*(midi-target); within=100*sum(abs(100*(f['midi']-target))<=config['toleranceCents'] for f in frames)/len(frames)
 note_match=100*sum(abs(((f['midi']-target+6)%12)-6)*100<=config['toleranceCents'] for f in frames)/len(frames)
 octave_match=100*sum(round(f['midi'])//12==round(target)//12 for f in frames)/len(frames)
 enough=coverage>=config['minimumVoicedPercent'] and len(frames)>=8 and end<=len(x)/sr
 status=('pass' if within>=config['minimumMatchPercent'] else 'fail') if enough else 'inconclusive'
 reason='Sufficient voiced evidence' if enough else 'Selected interval exceeds available audio' if end>len(x)/sr else 'Insufficient reliable voiced coverage'
 counts=collections.Counter(f['note'] for f in frames)
 spectral=[]
 for a,b in zip(np.linspace(start,end,4)[:-1],np.linspace(start,end,4)[1:]):
  local=[f for f in frames if a<=f['time']<=b]; signal=x[int(a*sr):int(b*sr)]
  if not local or len(signal)<256:continue
  measured=float(np.median([f['hz'] for f in local])); spectrum=abs(np.fft.rfft((signal-signal.mean())*np.hanning(len(signal)),131072)); freq=np.fft.rfftfreq(131072,1/sr); peaks=[]
  for harmonic in range(1,5):
   center=measured*harmonic; indices=np.where(abs(freq-center)<max(4,center*.025))[0]
   if not len(indices):continue
   k=indices[np.argmax(spectrum[indices])]; peaks.append({'harmonic':harmonic,'hz':round(float(freq[k]),2),'amplitude':round(float(spectrum[k]),2)})
  spectral.append({'interval':[round(float(a),3),round(float(b),3)],'yinHz':round(measured,2),'harmonics':peaks})
 return {**result,'status':status,'reason':reason,'measuredHz':round(hz,2),'measuredNote':label(midi),'dominantNote':counts.most_common(1)[0][0],'centsFromTarget':round(cents,1),'matchPercent':round(within,1),'noteMatchPercent':round(note_match,1),'octaveMatchPercent':round(octave_match,1),'medianConfidence':round(float(np.median([f['confidence'] for f in frames])),3),'noteCounts':dict(counts),'spectralChecks':spectral,'frames':frames}

if __name__=='__main__':
 import sys
 try:
  config=json.load(sys.stdin)
  print(json.dumps(analyze(config),allow_nan=False))
 except Exception as error:
  print(json.dumps({'status':'error','error':str(error)}))
