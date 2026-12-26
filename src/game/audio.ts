type TrexAudioKey =
  | 'roar1'
  | 'roar2'
  | 'step1'
  | 'step2'
  | 'step3'
  | 'devour'
  | 'jumpscare'
  | 'spinoRoar1'
  | 'spinoRoar2'
  | 'spinoRoar3'
  | 'spinoRoar4'
  | 'spinoJumpscare';

const TREX_AUDIO_URLS: Record<TrexAudioKey, string> = {
  roar1: '/assets/audio/trex_roar1.mp3',
  roar2: '/assets/audio/trex_roar2.mp3',
  step1: '/assets/audio/trex_step1.mp3',
  step2: '/assets/audio/trex_step2.mp3',
  step3: '/assets/audio/trex_step3.mp3',
  devour: '/assets/audio/trex_devour.mp3',
  jumpscare: '/assets/audio/trex_jumpscare.mp3',
  spinoRoar1: '/assets/audio/spino_roar1.mp3',
  spinoRoar2: '/assets/audio/spino_roar2.mp3',
  spinoRoar3: '/assets/audio/spino_roar3.mp3',
  spinoRoar4: '/assets/audio/spino_roar4.mp3',
  spinoJumpscare: '/assets/spino_jumpscare.mp3',
};

/**
 * Complete procedural Web Audio API soundscape + live Microphone noise detector + Niloticus sound buffers.
 */
export class HorrorAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private distortionCurve: Float32Array<ArrayBuffer> | null = null;
  private reverbBuffer: AudioBuffer | null = null;
  private sharedConvolver: ConvolverNode | null = null;
  private sharedReverbSend: GainNode | null = null;
  private readonly sampleBuffers: Partial<Record<TrexAudioKey, AudioBuffer>> = {};
  private samplesLoading = false;
  private stepVariantIdx = 0;
  private roarVariantIdx = 0;
  private spinoRoarVariantIdx = 0;
  private lastSpinoRoarAt = -10;
  private lastThunderTime = 0;

  // Helicopter continuous loop nodes
  private heliGain: GainNode | null = null;
  private heliLfo: OscillatorNode | null = null;
  private heliOsc: OscillatorNode | null = null;
  private heliNoiseGain: GainNode | null = null;

  // Microphone input state
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micTimeData: Float32Array<ArrayBuffer> | null = null;
  public micEnabled = false;
  public micSupported =
    typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  public micError: string | null = null;
  public micSensitivity = 2.1;
  public micLevel = 0;

  // Ambient heartbeat timer
  private heartbeatAccum = 0;
  private lastRoarAt = -10;

  public unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.85;
    this.masterGain.connect(this.ctx.destination);

    // Generate shared 3-second noise buffer (pinkish-white blend for natural rain/wind)
    const sampleRate = this.ctx.sampleRate;
    const len = sampleRate * 3;
    this.noiseBuffer = this.ctx.createBuffer(1, len, sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.055;
      b6 = white * 0.115926;
    }

    // Soft-clipping waveshaper for fierce T-Rex roar grit
    const curveLen = 1024;
    const curve = new Float32Array(new ArrayBuffer(curveLen * 4));
    for (let i = 0; i < curveLen; i++) {
      const x = (i * 2) / curveLen - 1;
      curve[i] = Math.tanh(x * 3.8);
    }
    this.distortionCurve = curve;

    // Simple procedural forest reverb impulse response (1.9s) — cached once to avoid runtime hitches
    const revLen = Math.floor(sampleRate * 1.9);
    this.reverbBuffer = this.ctx.createBuffer(2, revLen, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const chData = this.reverbBuffer.getChannelData(ch);
      for (let i = 0; i < revLen; i++) {
        const decay = Math.pow(1 - i / revLen, 2.3);
        chData[i] = (Math.random() * 2 - 1) * decay * 0.55;
      }
    }

    this.sharedConvolver = this.ctx.createConvolver();
    this.sharedConvolver.buffer = this.reverbBuffer;
    this.sharedReverbSend = this.ctx.createGain();
    this.sharedReverbSend.gain.value = 0.42;
    this.sharedConvolver.connect(this.sharedReverbSend);
    this.sharedReverbSend.connect(this.masterGain);

    this.startRainAndWind();
    this.initHelicopterLoop();
    void this.preloadTrexSamples();
  }

  private async preloadTrexSamples() {
    if (!this.ctx || this.samplesLoading) return;
    this.samplesLoading = true;
    const entries = Object.entries(TREX_AUDIO_URLS) as Array<[TrexAudioKey, string]>;
    await Promise.all(
      entries.map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok || !this.ctx) return;
          const arr = await res.arrayBuffer();
          if (!this.ctx) return;
          this.sampleBuffers[key] = await this.ctx.decodeAudioData(arr);
        } catch {
          // Safe fallback to procedural synth if audio clip fails to load
        }
      }),
    );
  }

  private playBufferClip(
    key: TrexAudioKey,
    volume: number,
    playbackRate = 1.0,
    delaySec = 0,
    reverbMix = 0.3,
  ): boolean {
    if (!this.ctx || !this.masterGain) return false;
    const buf = this.sampleBuffers[key];
    if (!buf) return false;
    const startAt = this.ctx.currentTime + delaySec;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = playbackRate;

    const g = this.ctx.createGain();
    g.gain.value = volume;
    src.connect(g);
    g.connect(this.masterGain);

    if (reverbMix > 0 && this.sharedConvolver) {
      const rg = this.ctx.createGain();
      rg.gain.value = reverbMix;
      g.connect(rg);
      rg.connect(this.sharedConvolver);
    }

    src.start(startAt);
    return true;
  }

  private startRainAndWind() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    // Primary heavy rain bed (bandpass mid-high hiss)
    const rainSrc = this.ctx.createBufferSource();
    rainSrc.buffer = this.noiseBuffer;
    rainSrc.loop = true;

    const rainHp = this.ctx.createBiquadFilter();
    rainHp.type = 'highpass';
    rainHp.frequency.value = 650;

    const rainLp = this.ctx.createBiquadFilter();
    rainLp.type = 'lowpass';
    rainLp.frequency.value = 5200;

    this.rainGain = this.ctx.createGain();
    this.rainGain.gain.value = 0.28;

    rainSrc.connect(rainHp);
    rainHp.connect(rainLp);
    rainLp.connect(this.rainGain);
    this.rainGain.connect(this.masterGain);
    rainSrc.start();

    // Canopy droplet patter (lower frequency rain drumming)
    const patterSrc = this.ctx.createBufferSource();
    patterSrc.buffer = this.noiseBuffer;
    patterSrc.loop = true;

    const patterLp = this.ctx.createBiquadFilter();
    patterLp.type = 'bandpass';
    patterLp.frequency.value = 280;
    patterLp.Q.value = 0.7;

    const patterGain = this.ctx.createGain();
    patterGain.gain.value = 0.34;
    patterSrc.connect(patterLp);
    patterLp.connect(patterGain);
    patterGain.connect(this.masterGain);
    patterSrc.start();

    // Eerie wind howling softly through pine trees
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 210;
    this.windFilter.Q.value = 3.2;

    const windGain = this.ctx.createGain();
    windGain.gain.value = 0.16;

    windSrc.connect(this.windFilter);
    this.windFilter.connect(windGain);
    windGain.connect(this.masterGain);
    windSrc.start();
  }

  private initHelicopterLoop() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    this.heliGain = this.ctx.createGain();
    this.heliGain.gain.value = 0.0;
    this.heliGain.connect(this.masterGain);

    // Rotor chop noise modulated by blade-pass LFO (~11.5 Hz)
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = this.noiseBuffer;
    noiseSrc.loop = true;

    const chopFilter = this.ctx.createBiquadFilter();
    chopFilter.type = 'lowpass';
    chopFilter.frequency.value = 240;

    this.heliNoiseGain = this.ctx.createGain();
    this.heliNoiseGain.gain.value = 0.4;

    this.heliLfo = this.ctx.createOscillator();
    this.heliLfo.type = 'triangle';
    this.heliLfo.frequency.value = 11.2;

    const lfoDepth = this.ctx.createGain();
    lfoDepth.gain.value = 0.35;
    this.heliLfo.connect(lfoDepth);
    lfoDepth.connect(this.heliNoiseGain.gain);

    noiseSrc.connect(chopFilter);
    chopFilter.connect(this.heliNoiseGain);
    this.heliNoiseGain.connect(this.heliGain);

    // Turbine hum
    this.heliOsc = this.ctx.createOscillator();
    this.heliOsc.type = 'sawtooth';
    this.heliOsc.frequency.value = 68;
    const oscLp = this.ctx.createBiquadFilter();
    oscLp.type = 'lowpass';
    oscLp.frequency.value = 160;
    const oscGain = this.ctx.createGain();
    oscGain.gain.value = 0.14;
    this.heliOsc.connect(oscLp);
    oscLp.connect(oscGain);
    oscGain.connect(this.heliGain);

    noiseSrc.start();
    this.heliLfo.start();
    this.heliOsc.start();
  }

  public setHelicopterIntensity(intensity: number) {
    if (!this.ctx || !this.heliGain) return;
    const clamped = Math.max(0, Math.min(1, intensity));
    this.heliGain.gain.setTargetAtTime(clamped * 0.48, this.ctx.currentTime, 0.25);
  }

  public async toggleMicrophone(enable?: boolean): Promise<boolean> {
    const next = enable !== undefined ? enable : !this.micEnabled;
    if (!next) {
      this.disableMicrophone();
      return false;
    }

    if (!this.micSupported) {
      this.micError = '이 브라우저는 마이크를 지원하지 않습니다.';
      this.micEnabled = false;
      return false;
    }

    try {
      this.unlock();
      if (!this.ctx) return false;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: true,
        },
      });
      this.micStream = stream;
      this.micSource = this.ctx.createMediaStreamSource(stream);
      this.micAnalyser = this.ctx.createAnalyser();
      this.micAnalyser.fftSize = 512;
      this.micAnalyser.smoothingTimeConstant = 0.4;
      this.micTimeData = new Float32Array(new ArrayBuffer(this.micAnalyser.fftSize * 4));
      this.micSource.connect(this.micAnalyser);
      this.micEnabled = true;
      this.micError = null;
      return true;
    } catch {
      this.micError = '마이크 권한이 거부되었거나 장치를 찾을 수 없습니다.';
      this.micEnabled = false;
      return false;
    }
  }

  public disableMicrophone() {
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.micSource = null;
    }
    this.micAnalyser = null;
    this.micEnabled = false;
    this.micLevel = 0;
  }

  public update(dt: number, elapsed: number, trexDistance: number, dangerLevel: number) {
    if (this.windFilter && this.ctx) {
      const gust = 185 + Math.sin(elapsed * 0.27) * 65 + Math.sin(elapsed * 0.71) * 28;
      this.windFilter.frequency.setTargetAtTime(gust, this.ctx.currentTime, 0.2);
    }

    // Update live microphone RMS level
    if (this.micEnabled && this.micAnalyser && this.micTimeData) {
      this.micAnalyser.getFloatTimeDomainData(this.micTimeData);
      let sum = 0;
      for (let i = 0; i < this.micTimeData.length; i++) {
        const s = this.micTimeData[i];
        sum += s * s;
      }
      const rms = Math.sqrt(sum / this.micTimeData.length);
      // Responsive low noise floor so whispers, breathing, and soft speech register quickly
      const noiseFloor = 0.004;
      const adjusted = Math.max(0, (rms - noiseFloor) * 16.5 * this.micSensitivity);
      const target = Math.min(1, adjusted);
      this.micLevel += (target - this.micLevel) * Math.min(1, dt * 16);
    } else {
      this.micLevel = Math.max(0, this.micLevel - dt * 5);
    }

    // Dynamic heartbeat when T-Rex is close or chasing
    const proximity = Math.max(0, Math.min(1, 1 - (trexDistance - 8) / 42));
    const heartIntensity = Math.max(proximity * 0.85, dangerLevel * 0.95);
    if (heartIntensity > 0.12 && this.ctx) {
      const bpm = 64 + heartIntensity * 96;
      this.heartbeatAccum += dt;
      const period = 60 / bpm;
      if (this.heartbeatAccum >= period) {
        this.heartbeatAccum -= period;
        this.playHeartbeat(heartIntensity);
      }
    }
  }

  private playHeartbeat(intensity: number) {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(0.45, intensity * 0.42);
    [0, 0.16].forEach((offset, idx) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(idx === 0 ? 58 : 48, now + offset);
      osc.frequency.exponentialRampToValueAtTime(28, now + offset + 0.13);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(idx === 0 ? vol : vol * 0.68, now + offset + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.18);
      osc.connect(gain);
      gain.connect(this.masterGain!);
      osc.start(now + offset);
      osc.stop(now + offset + 0.2);
    });
  }

  /**
   * Iconic booming T-Rex "크아아아앙!" roar with layered sub-bass, vocal formants,
   * raspy roar breath, distortion, and forest canyon reverb tail.
   */
  public playTrexRoar(distance: number, force = false) {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    if (!force && now - this.lastRoarAt < 3.4) return;
    this.lastRoarAt = now;

    const atten = force ? 1.0 : Math.max(0.32, Math.min(1.0, 1.0 - (distance - 10) / 105));
    const key: TrexAudioKey = this.roarVariantIdx++ % 2 === 0 ? 'roar1' : 'roar2';
    if (this.playBufferClip(key, atten * 0.95, 0.98 + Math.random() * 0.05, 0, 0.45)) {
      return;
    }

    if (!this.noiseBuffer || !this.distortionCurve) return;
    const dur = 3.1;

    const roarBus = this.ctx.createGain();
    roarBus.gain.setValueAtTime(0.001, now);
    roarBus.gain.linearRampToValueAtTime(1.0 * atten, now + 0.14);
    roarBus.gain.setValueAtTime(0.9 * atten, now + 1.35);
    roarBus.gain.exponentialRampToValueAtTime(0.001, now + dur);

    roarBus.connect(this.masterGain);
    if (this.sharedConvolver) {
      roarBus.connect(this.sharedConvolver);
    }

    // 1. Heavy booming sub-bass groan
    const sub = this.ctx.createOscillator();
    sub.type = 'sawtooth';
    sub.frequency.setValueAtTime(68, now);
    sub.frequency.exponentialRampToValueAtTime(92, now + 0.24);
    sub.frequency.exponentialRampToValueAtTime(42, now + dur * 0.94);
    const subLp = this.ctx.createBiquadFilter();
    subLp.type = 'lowpass';
    subLp.frequency.value = 165;
    const subGain = this.ctx.createGain();
    subGain.gain.value = 0.72;
    sub.connect(subLp);
    subLp.connect(subGain);
    subGain.connect(roarBus);

    // 2. Dissonant hollow metallic scream harmonics matching Parasitic Rex roar!
    const shaper = this.ctx.createWaveShaper();
    shaper.curve = this.distortionCurve;
    shaper.oversample = '2x';

    const formant1 = this.ctx.createBiquadFilter();
    formant1.type = 'bandpass';
    formant1.frequency.setValueAtTime(340, now);
    formant1.frequency.exponentialRampToValueAtTime(520, now + 0.35);
    formant1.frequency.exponentialRampToValueAtTime(240, now + dur);
    formant1.Q.value = 3.8; // hollow metallic tube resonance

    const formant2 = this.ctx.createBiquadFilter();
    formant2.type = 'peaking';
    formant2.frequency.setValueAtTime(760, now);
    formant2.frequency.exponentialRampToValueAtTime(1180, now + 0.45);
    formant2.frequency.exponentialRampToValueAtTime(480, now + dur);
    formant2.gain.value = 9;

    // Dissonant chord cluster (creates unmistakable eerie Parasitic Rex metallic shriek)
    [98, 107.5, 196, 277.5].forEach((baseFreq, i) => {
      const osc = this.ctx!.createOscillator();
      osc.type = i >= 2 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(baseFreq * 1.15, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.32, now + 0.22);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.88, now + 1.45);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.52, now + dur);

      const vib = this.ctx!.createOscillator();
      vib.frequency.value = 31 + i * 9; // harsh parasitic rasp tremor
      const vibGain = this.ctx!.createGain();
      vibGain.gain.value = baseFreq * 0.11;
      vib.connect(vibGain);
      vibGain.connect(osc.frequency);

      const g = this.ctx!.createGain();
      g.gain.value = i === 3 ? 0.22 : i === 2 ? 0.32 : 0.4;
      osc.connect(g);
      g.connect(shaper);
      osc.start(now);
      vib.start(now);
      osc.stop(now + dur);
      vib.stop(now + dur);
    });

    shaper.connect(formant1);
    formant1.connect(formant2);
    formant2.connect(roarBus);

    // 3. Wet ragged air hiss rushing through jawless torn throat
    const breath = this.ctx.createBufferSource();
    breath.buffer = this.noiseBuffer;
    const breathBp = this.ctx.createBiquadFilter();
    breathBp.type = 'bandpass';
    breathBp.frequency.setValueAtTime(1350, now);
    breathBp.frequency.exponentialRampToValueAtTime(380, now + dur * 0.92);
    breathBp.Q.value = 1.6;
    const breathGain = this.ctx.createGain();
    breathGain.gain.setValueAtTime(0.01, now);
    breathGain.gain.linearRampToValueAtTime(0.95, now + 0.12);
    breathGain.gain.exponentialRampToValueAtTime(0.02, now + dur * 0.96);
    breath.connect(breathBp);
    breathBp.connect(breathGain);
    breathGain.connect(roarBus);

    sub.start(now);
    breath.start(now);
    sub.stop(now + dur);
    breath.stop(now + dur);
  }

  /**
   * Niloticus-inspired multi-stage Jumpscare Audio (~3.6s):
   * 0.0s: Piercing horror sting + heavy metallic bass slam
   * 0.65s: Rising distorted guttural monster shriek as it rears back
   * 1.55s: Explosive strike shriek + wet tendril grab/slaps + tearing bone crunch & devouring gulp!
   */
  public playJumpscareSequence() {
    if (!this.ctx || !this.masterGain) return;

    // Play the exact pre-decoded Niloticus jumpscare sound + layered devour growl with zero CPU lag!
    const playedMain = this.playBufferClip('jumpscare', 1.0, 1.0, 0, 0.2);
    this.playBufferClip('devour', 0.42, 0.96, 1.4, 0.25);
    if (playedMain) return;

    if (!this.noiseBuffer || !this.distortionCurve) return;
    const now = this.ctx.currentTime;

    const bus = this.ctx.createGain();
    bus.gain.setValueAtTime(1.0, now);
    bus.connect(this.masterGain);
    if (this.sharedConvolver) {
      bus.connect(this.sharedConvolver);
    }

    // --- Stage 1 (0.0s): Sharp horror impact slam + metallic shriek sting ---
    const slamOsc = this.ctx.createOscillator();
    slamOsc.type = 'sine';
    slamOsc.frequency.setValueAtTime(150, now);
    slamOsc.frequency.exponentialRampToValueAtTime(26, now + 0.55);
    const slamGain = this.ctx.createGain();
    slamGain.gain.setValueAtTime(0.001, now);
    slamGain.gain.linearRampToValueAtTime(1.0, now + 0.012);
    slamGain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    slamOsc.connect(slamGain);
    slamGain.connect(bus);
    slamOsc.start(now);
    slamOsc.stop(now + 0.65);

    [415, 622, 878, 1245].forEach((freq, idx) => {
      const osc = this.ctx!.createOscillator();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'square';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.78, now + 0.72);
      const bp = this.ctx!.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = freq * 1.15;
      bp.Q.value = 2.2;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.26, now + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.75);
      osc.connect(bp);
      bp.connect(g);
      g.connect(bus);
      osc.start(now);
      osc.stop(now + 0.78);
    });

    // --- Stage 2 & 3 (0.35s - 2.65s): Rearing inhale -> explosive lunging monster shriek ---
    const shaper = this.ctx.createWaveShaper();
    shaper.curve = this.distortionCurve;
    shaper.oversample = '2x';

    const formant = this.ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(360, now + 0.25);
    formant.frequency.exponentialRampToValueAtTime(980, now + 1.55);
    formant.frequency.exponentialRampToValueAtTime(310, now + 2.7);
    formant.Q.value = 2.8;

    const screamEnv = this.ctx.createGain();
    screamEnv.gain.setValueAtTime(0.001, now + 0.2);
    screamEnv.gain.linearRampToValueAtTime(0.55, now + 0.85);
    screamEnv.gain.linearRampToValueAtTime(1.0, now + 1.58);
    screamEnv.gain.setValueAtTime(0.85, now + 2.15);
    screamEnv.gain.exponentialRampToValueAtTime(0.001, now + 2.85);

    shaper.connect(formant);
    formant.connect(screamEnv);
    screamEnv.connect(bus);

    [92, 138, 224, 342].forEach((f, idx) => {
      const osc = this.ctx!.createOscillator();
      osc.type = idx >= 2 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(f * 0.9, now + 0.25);
      osc.frequency.exponentialRampToValueAtTime(f * 1.48, now + 1.55);
      osc.frequency.exponentialRampToValueAtTime(f * 0.62, now + 2.75);

      const fm = this.ctx!.createOscillator();
      fm.frequency.value = 34 + idx * 11;
      const fmG = this.ctx!.createGain();
      fmG.gain.value = f * 0.14;
      fm.connect(fmG);
      fmG.connect(osc.frequency);

      const og = this.ctx!.createGain();
      og.gain.value = idx === 3 ? 0.24 : 0.34;
      osc.connect(og);
      og.connect(shaper);
      osc.start(now + 0.2);
      fm.start(now + 0.2);
      osc.stop(now + 2.85);
      fm.stop(now + 2.85);
    });

    // --- Stage 3/4 (1.55s - 3.35s): Tendril lash, wet flesh tear, bone crunch & devouring gulp! ---
    const crunchTimes = [1.58, 1.82, 2.08, 2.34, 2.65];
    crunchTimes.forEach((offset, idx) => {
      const src = this.ctx!.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx!.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(idx < 2 ? 1650 : 920 - idx * 120, now + offset);
      bp.frequency.exponentialRampToValueAtTime(240, now + offset + 0.24);
      bp.Q.value = 1.9;

      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.001, now + offset);
      g.gain.linearRampToValueAtTime(idx < 2 ? 0.85 : 0.95, now + offset + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.28);

      src.connect(bp);
      bp.connect(g);
      g.connect(bus);
      src.start(now + offset, (idx * 0.37) % 1.5, 0.32);

      // Deep wet swallow / thump under crunch
      const thud = this.ctx!.createOscillator();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(idx >= 3 ? 88 : 120, now + offset);
      thud.frequency.exponentialRampToValueAtTime(30, now + offset + 0.2);
      const tg = this.ctx!.createGain();
      tg.gain.setValueAtTime(0.001, now + offset);
      tg.gain.linearRampToValueAtTime(0.72, now + offset + 0.012);
      tg.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.24);
      thud.connect(tg);
      tg.connect(bus);
      thud.start(now + offset);
      thud.stop(now + offset + 0.26);
    });
  }

  public playTrexFootstep(distance: number) {
    if (!this.ctx || !this.masterGain) return;
    const atten = Math.max(0, 1 - distance / 118);
    if (atten <= 0.03) return;
    const vol = Math.min(1.0, Math.pow(atten, 1.35) * 1.15);

    const stepKeys: TrexAudioKey[] = ['step1', 'step2', 'step3'];
    const key = stepKeys[this.stepVariantIdx++ % stepKeys.length];
    if (this.playBufferClip(key, vol * 0.88, 0.94 + Math.random() * 0.12, 0, 0.16)) {
      return;
    }

    if (!this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    // Deep resonant "쿵!" earth-shaking sub-bass thump
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(98, now);
    osc.frequency.exponentialRampToValueAtTime(22, now + 0.34);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.48);

    // Secondary ground rumble echo
    const sub2 = this.ctx.createOscillator();
    sub2.type = 'triangle';
    sub2.frequency.setValueAtTime(56, now + 0.04);
    sub2.frequency.exponentialRampToValueAtTime(20, now + 0.42);
    const g2 = this.ctx.createGain();
    g2.gain.setValueAtTime(0.001, now + 0.04);
    g2.gain.linearRampToValueAtTime(vol * 0.55, now + 0.07);
    g2.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    sub2.connect(g2);
    g2.connect(this.masterGain);
    sub2.start(now + 0.04);
    sub2.stop(now + 0.5);

    // Wet mud splash & heavy branch snap
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 380 + atten * 560;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vol * 0.62, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    noise.connect(lp);
    lp.connect(ng);
    ng.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.3);
  }

  public playPlayerFootstep(mode: 'crouch' | 'walk' | 'sprint') {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const vol = mode === 'crouch' ? 0.045 : mode === 'walk' ? 0.14 : 0.28;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = mode === 'sprint' ? 680 + Math.random() * 240 : 420 + Math.random() * 180;
    bp.Q.value = 1.4;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random() * 1.5, 0.14);
  }

  public playJumpLand(isLanding: boolean) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const vol = isLanding ? 0.34 : 0.16;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isLanding ? 92 : 68, now);
    osc.frequency.exponentialRampToValueAtTime(32, now + 0.15);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  public playThunder() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    if (now - this.lastThunderTime < 6) return;
    this.lastThunderTime = now;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(380, now);
    lp.frequency.exponentialRampToValueAtTime(85, now + 2.8);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.62, now + 0.15);
    g.gain.exponentialRampToValueAtTime(0.28, now + 0.8);
    g.gain.exponentialRampToValueAtTime(0.001, now + 3.4);

    src.connect(lp);
    lp.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 3.5);
  }

  public playSyringeTick(progress: number) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 500 + progress * 900;
    bp.Q.value = 4.5;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random(), 0.14);
  }

  public playSampleComplete() {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = this.ctx!.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = this.ctx!.createGain();
      g.gain.setValueAtTime(0.001, now + idx * 0.075);
      g.gain.linearRampToValueAtTime(0.16, now + idx * 0.075 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.075 + 0.34);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now + idx * 0.075);
      osc.stop(now + idx * 0.075 + 0.36);
    });
  }

  public playDistressSignal() {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < 4; i++) {
      const t = now + i * 0.24;
      const osc = this.ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.value = i % 2 === 0 ? 880 : 1120;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1800;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.14, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
      osc.connect(lp);
      lp.connect(g);
      g.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.21);
    }
  }

  public playFlashlightClick() {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1600, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.035);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  public playExhaustedPant() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(620, now);
    bp.frequency.exponentialRampToValueAtTime(340, now + 0.34);
    bp.Q.value = 2.4;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.36);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random() * 1.4, 0.38);
  }

  public playDinoFightHit(distance: number, isHeavy: boolean) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const atten = Math.max(0, 1 - distance / 95);
    if (atten <= 0.04) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(0.85, atten * (isHeavy ? 0.8 : 0.45));

    const thud = this.ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(isHeavy ? 115 : 140, now);
    thud.frequency.exponentialRampToValueAtTime(28, now + 0.24);
    const tg = this.ctx.createGain();
    tg.gain.setValueAtTime(0.001, now);
    tg.gain.linearRampToValueAtTime(vol, now + 0.015);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    thud.connect(tg);
    tg.connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.3);

    const crunch = this.ctx.createBufferSource();
    crunch.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = isHeavy ? 680 : 940;
    bp.Q.value = 1.6;
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.001, now);
    cg.gain.linearRampToValueAtTime(vol * 0.7, now + 0.01);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    crunch.connect(bp);
    bp.connect(cg);
    cg.connect(this.masterGain);
    crunch.start(now, Math.random(), 0.24);
  }

  public playPlayerHurt(heavy: boolean) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    const thud = this.ctx.createOscillator();
    thud.type = 'sawtooth';
    thud.frequency.setValueAtTime(heavy ? 165 : 195, now);
    thud.frequency.exponentialRampToValueAtTime(34, now + 0.26);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(heavy ? 0.65 : 0.45, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    thud.connect(g);
    g.connect(this.masterGain);
    thud.start(now);
    thud.stop(now + 0.32);

    const tear = this.ctx.createBufferSource();
    tear.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1450, now);
    bp.frequency.exponentialRampToValueAtTime(420, now + 0.22);
    bp.Q.value = 1.4;
    const tg = this.ctx.createGain();
    tg.gain.setValueAtTime(0.001, now);
    tg.gain.linearRampToValueAtTime(0.5, now + 0.01);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    tear.connect(bp);
    bp.connect(tg);
    tg.connect(this.masterGain);
    tear.start(now, Math.random(), 0.26);
  }

  public playWaterSplash() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1100, now);
    bp.frequency.exponentialRampToValueAtTime(320, now + 0.24);
    bp.Q.value = 0.85;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random(), 0.28);
  }

  public playSpinoRoar(distance: number, force = false) {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    if (!force && now - this.lastSpinoRoarAt < 2.8) return;
    this.lastSpinoRoarAt = now;

    const atten = force ? 1.0 : Math.max(0.24, Math.min(1.0, 1.0 - (distance - 10) / 108));
    const keys: TrexAudioKey[] = ['spinoRoar1', 'spinoRoar2', 'spinoRoar3', 'spinoRoar4'];
    const key = keys[this.spinoRoarVariantIdx++ % keys.length];
    if (this.playBufferClip(key, atten * 0.96, 0.97 + Math.random() * 0.06, 0, 0.42)) {
      return;
    }

    if (!this.noiseBuffer) return;
    const dur = 2.05;

    const bus = this.ctx.createGain();
    bus.gain.setValueAtTime(0.001, now);
    bus.gain.linearRampToValueAtTime(0.72 * atten, now + 0.14);
    bus.gain.exponentialRampToValueAtTime(0.001, now + dur);
    bus.connect(this.masterGain);
    if (this.sharedConvolver) bus.connect(this.sharedConvolver);

    // Deep crocodilian amphibious bellow + raspy hiss fallback
    [54, 81, 132].forEach((freq, idx) => {
      const osc = this.ctx!.createOscillator();
      osc.type = idx === 2 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq * 1.12, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.65, now + dur);
      const lp = this.ctx!.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 580;
      const og = this.ctx!.createGain();
      og.gain.value = idx === 0 ? 0.52 : 0.3;
      osc.connect(lp);
      lp.connect(og);
      og.connect(bus);
      osc.start(now);
      osc.stop(now + dur);
    });

    const hiss = this.ctx.createBufferSource();
    hiss.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(920, now);
    hp.Q.value = 1.8;
    const hg = this.ctx.createGain();
    hg.gain.setValueAtTime(0.01, now);
    hg.gain.linearRampToValueAtTime(0.42, now + 0.12);
    hg.gain.exponentialRampToValueAtTime(0.01, now + dur * 0.9);
    hiss.connect(hp);
    hp.connect(hg);
    hg.connect(bus);
    hiss.start(now, Math.random(), dur);
  }

  public playSpinoBreachSplash(distance: number) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const atten = Math.max(0.18, Math.min(1.0, 1.0 - (distance - 6) / 90));
    const now = this.ctx.currentTime;

    // Massive upward breach boom + foaming water crash
    const boom = this.ctx.createOscillator();
    boom.type = 'sine';
    boom.frequency.setValueAtTime(118, now);
    boom.frequency.exponentialRampToValueAtTime(24, now + 0.42);
    const bg = this.ctx.createGain();
    bg.gain.setValueAtTime(0.001, now);
    bg.gain.linearRampToValueAtTime(0.75 * atten, now + 0.02);
    bg.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    boom.connect(bg);
    bg.connect(this.masterGain);
    boom.start(now);
    boom.stop(now + 0.48);

    const splash = this.ctx.createBufferSource();
    splash.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1450, now);
    bp.frequency.exponentialRampToValueAtTime(260, now + 0.85);
    bp.Q.value = 0.65;
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(0.001, now);
    sg.gain.linearRampToValueAtTime(0.68 * atten, now + 0.045);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.92);
    splash.connect(bp);
    bp.connect(sg);
    sg.connect(this.masterGain);
    if (this.sharedConvolver) sg.connect(this.sharedConvolver);
    splash.start(now, Math.random(), 0.95);
  }

  public playSpinoSlash(distance: number) {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const atten = Math.max(0.2, Math.min(1.0, 1.0 - distance / 55));
    const now = this.ctx.currentTime;
    const whoosh = this.ctx.createBufferSource();
    whoosh.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1850, now);
    bp.frequency.exponentialRampToValueAtTime(420, now + 0.24);
    bp.Q.value = 1.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.45 * atten, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    whoosh.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    whoosh.start(now, Math.random(), 0.28);
  }

  /**
   * Matches the exact 4.1s Spinosaurus jumpscare video audio:
   * - 0.00s: Extracted video roar at natural 1.0x pitch + sudden punch
   * - 3.38s: Heavy jaw snap chomp & dark swallow gulp as jaws clamp shut
   */
  public playSpinoJumpscareSequence() {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const playedMain = this.playBufferClip('spinoJumpscare', 1.0, 1.0, 0, 0.22);
    if (!playedMain) {
      this.playSpinoRoar(4, true);
    }

    // Subtle instant jump impact punch at 0.0s
    const punch = this.ctx.createOscillator();
    punch.type = 'sine';
    punch.frequency.setValueAtTime(140, now);
    punch.frequency.exponentialRampToValueAtTime(28, now + 0.32);
    const pg = this.ctx.createGain();
    pg.gain.setValueAtTime(0.001, now);
    pg.gain.linearRampToValueAtTime(0.68, now + 0.01);
    pg.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    punch.connect(pg);
    pg.connect(this.masterGain);
    punch.start(now);
    punch.stop(now + 0.38);

    // Jaw snap chomp + dark gullet swallow at ~3.38s (p ≈ 0.82 of 4.1s)
    if (this.noiseBuffer) {
      const t = now + 3.38;
      const chomp = this.ctx.createBufferSource();
      chomp.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1250, t);
      bp.frequency.exponentialRampToValueAtTime(180, t + 0.22);
      bp.Q.value = 1.4;
      const cg = this.ctx.createGain();
      cg.gain.setValueAtTime(0.001, t);
      cg.gain.linearRampToValueAtTime(0.92, t + 0.012);
      cg.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      chomp.connect(bp);
      bp.connect(cg);
      cg.connect(this.masterGain);
      chomp.start(t, Math.random(), 0.3);

      const gulp = this.ctx.createOscillator();
      gulp.type = 'sine';
      gulp.frequency.setValueAtTime(105, t + 0.04);
      gulp.frequency.exponentialRampToValueAtTime(24, t + 0.45);
      const gg = this.ctx.createGain();
      gg.gain.setValueAtTime(0.001, t + 0.04);
      gg.gain.linearRampToValueAtTime(0.85, t + 0.08);
      gg.gain.exponentialRampToValueAtTime(0.001, t + 0.48);
      gulp.connect(gg);
      gg.connect(this.masterGain);
      gulp.start(t + 0.04);
      gulp.stop(t + 0.5);
    }
  }

  public dispose() {
    this.disableMicrophone();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
