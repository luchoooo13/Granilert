(function (root, factory) {
  const SoundEngine = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = SoundEngine;
  if (root) root.GranilertSoundEngine = SoundEngine;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const SOUND_FILES = new Set(['alerta', 'sismica', 'sirena', 'pulso', 'alerta_inminente']);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));

  class GranilertSoundEngine {
    constructor(options = {}) {
      // Acepta tanto new Engine(callback) como new Engine({ onState, ... }).
      if (typeof options === 'function') options = { onState: options };
      const AudioCtor = options.AudioCtor || (typeof Audio !== 'undefined' ? Audio : null);
      if (!options.audio && !AudioCtor) throw new Error('HTMLAudio no está disponible en este navegador');
      this.audio = options.audio || new AudioCtor();
      this.audio.preload = 'auto';
      this.audio.playsInline = true;
      if (this.audio.setAttribute) this.audio.setAttribute('playsinline', '');
      this.baseUrl = options.baseUrl || (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/');
      this.onState = typeof options.onState === 'function' ? options.onState : () => {};
      this.generation = 0;
      this.pendingFinish = null;
      this.currentUrl = '';
      this.running = false;
      this.unlocked = false;
      this.state = 'locked';
      this._setState('locked');
    }

    _setState(state) {
      this.state = state;
      if (state === 'playing' || state === 'ready') this.unlocked = true;
      try { this.onState(state, { unlocked: this.unlocked }); } catch (_) {}
    }

    _setSource(name) {
      const file = SOUND_FILES.has(name) ? name : 'alerta_inminente';
      const url = new URL('sounds/' + file + '.wav', this.baseUrl).href;
      if (url === this.currentUrl) return;
      try { this.audio.pause(); } catch (_) {}
      this.audio.src = url;
      this.currentUrl = url;
      if (typeof this.audio.load === 'function') this.audio.load();
    }

    _playOnce(name, volume) {
      const audio = this.audio;
      this._setSource(name);
      audio.loop = false;
      audio.muted = false;
      audio.volume = clamp(volume, 0, 1);
      try { audio.currentTime = 0; } catch (_) {}

      return new Promise((resolve, reject) => {
        let settled = false;
        const finish = error => {
          if (settled) return;
          settled = true;
          audio.removeEventListener('ended', onEnded);
          audio.removeEventListener('error', onError);
          if (this.pendingFinish === finish) this.pendingFinish = null;
          if (error) reject(error);
          else resolve();
        };
        const onEnded = () => finish();
        const onError = error => finish(error instanceof Error ? error : new Error('No se pudo cargar alerta_inminente.wav'));
        this.pendingFinish = () => finish();
        audio.addEventListener('ended', onEnded, { once: true });
        audio.addEventListener('error', onError, { once: true });

        let playback;
        try { playback = audio.play(); }
        catch (error) { finish(error); return; }
        if (playback && typeof playback.then === 'function') {
          playback.then(() => this._setState('playing'), onError);
        } else this._setState('playing');
      });
    }

    start(options = {}) {
      this.stop();
      const generation = this.generation;
      const sound = options.sound || 'alerta_inminente';
      const volume = clamp(options.volume == null ? 1 : options.volume, 0, 1);
      const shouldRepeat = () => typeof options.repeat === 'function' ? !!options.repeat() : !!options.repeat;
      const speak = typeof options.speak === 'function' ? options.speak : null;
      this.running = true;
      this._setState('starting');

      const run = async () => {
        try {
          do {
            if (generation !== this.generation || !this.running) return false;
            await this._playOnce(sound, volume);
            if (generation !== this.generation || !this.running) return false;
            if (speak) await speak();
          } while (shouldRepeat() && this.running && generation === this.generation);
          if (generation === this.generation) {
            this.running = false;
            this._setState(this.unlocked ? 'ready' : 'locked');
          }
          return true;
        } catch (error) {
          if (generation === this.generation) {
            this.running = false;
            this._setState('blocked');
          }
          throw error;
        }
      };
      return run();
    }

    sample(sound = 'alerta_inminente', volume = 1, durationMs = 1800) {
      this.stop();
      const generation = this.generation;
      this.running = true;
      this._setState('starting');
      let failed = false;
      const timer = setTimeout(() => {
        if (generation === this.generation) this.stop();
      }, Math.max(100, Number(durationMs) || 1800));
      return this._playOnce(sound, clamp(volume, 0, 1)).then(() => true).catch(error => {
        failed = true;
        if (generation === this.generation) this._setState('blocked');
        throw error;
      }).finally(() => {
        clearTimeout(timer);
        if (generation === this.generation) {
          this.running = false;
          if (!failed) this._setState(this.unlocked ? 'ready' : 'locked');
        }
      });
    }

    unlock() {
      if (this.unlocked) return Promise.resolve(true);
      this._setSource('alerta_inminente');
      const audio = this.audio;
      audio.muted = true;
      audio.volume = 0;
      let playback;
      try { playback = audio.play(); } catch (error) { audio.muted = false; throw error; }
      return Promise.resolve(playback).then(() => {
        this.unlocked = true;
        this._setState('ready');
        try { audio.pause(); audio.currentTime = 0; } catch (_) {}
        audio.muted = false;
        audio.volume = 1;
        return true;
      }).catch(error => {
        audio.muted = false;
        audio.volume = 1;
        this._setState('blocked');
        throw error;
      });
    }

    stop() {
      this.generation++;
      this.running = false;
      const finish = this.pendingFinish;
      this.pendingFinish = null;
      if (finish) { try { finish(); } catch (_) {} }
      try { this.audio.pause(); this.audio.currentTime = 0; } catch (_) {}
      this._setState(this.unlocked ? 'ready' : 'locked');
    }
  }

  return GranilertSoundEngine;
});
