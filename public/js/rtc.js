/**
 * Full-mesh WebRTC video table (up to 6 peers) with minimal signaling.
 */
const DEBUG = (() => { try { return !!localStorage.getItem('pit:debug'); } catch { return false; } })();
const dlog = (...a) => { if (DEBUG) console.info('[rtc]', ...a); };

export class Mesh {
  /**
   * @param {object} opts
   * @param {string} opts.selfPid
   * @param {RTCIceServer[]} [opts.iceServers]
   * @param {(toPid:string, data:object)=>Promise<void>} opts.send
   * @param {(pid:string, stream:MediaStream)=>void} [opts.onTrack]
   * @param {(pid:string, obj:object)=>void} [opts.onData]
   * @param {(pid:string, state:string)=>void} [opts.onPeerState]
   * @param {number} [opts.maxBitrate=1200000]
   */
  constructor({ selfPid, iceServers = [], send, onTrack, onData, onPeerState, onDataOpen, maxBitrate = 1200000 }) {
    this.selfPid = selfPid;
    this.iceServers = iceServers;
    this.send = send;
    this.onTrack = onTrack || (() => {});
    this.onData = onData || (() => {});
    this.onPeerState = onPeerState || (() => {});
    this.onDataOpen = onDataOpen || (() => {}); // data channel (re)opened: send snapshots here
    this.maxBitrate = maxBitrate;
    this.peers = new Map();
    this.localStream = null;
    this._queues = new Map(); // pid -> Promise; all signaling work for a peer runs serially
  }

  /** Run fn after all previously queued work for this pid (signaling must never interleave). */
  _enqueue(pid, fn) {
    const prev = this._queues.get(pid) || Promise.resolve();
    const next = prev.then(fn).catch((err) => console.warn('[rtc]', pid, err));
    this._queues.set(pid, next);
    return next;
  }

  /**
   * Ensure a peer entry exists for the given pid.
   * @param {string} pid
   * @returns {{pc:RTCPeerConnection, dc:RTCDataChannel, initiator:boolean, stream:MediaStream|null, lastOfferAt:number, timers:{}}}
   */
  _ensurePeer(pid) {
    if (this.peers.has(pid)) return this.peers.get(pid);

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const dc = pc.createDataChannel('pit', { negotiated: true, id: 0, ordered: true });
    const initiator = this.selfPid < pid;

    const peer = {
      pc,
      dc,
      initiator,
      stream: null,
      lastOfferAt: 0,
      retries: 0,
      sid: Math.random().toString(36).slice(2), // our session id for this pc
      remoteSid: null, // initiator's session id we answered (non-initiator side)
      timers: {},
    };
    if (initiator) {
      pc.addTransceiver('audio', { direction: 'sendrecv' });
      pc.addTransceiver('video', { direction: 'sendrecv' });
      this._attachLocal(peer);
    }

    dc.onopen = () => { try { this.onDataOpen(pid); } catch (_) {} };
    dc.onmessage = (e) => {
      try {
        const obj = JSON.parse(e.data);
        this.onData(pid, obj);
      } catch (_) {}
    };

    pc.ontrack = (e) => {
      try {
        peer.stream = e.streams[0] || peer.stream || new MediaStream();
        if (!e.streams[0]) peer.stream.addTrack(e.track);
        this.onTrack(pid, peer.stream);
      } catch (err) {
        console.warn('[rtc]', pid, err);
      }
    };

    pc.onconnectionstatechange = () => {
      try {
        const state = pc.connectionState;
        this.onPeerState(pid, state);

        if (state === 'connected') {
          this._applyEncoding(peer);
        } else if (state === 'failed' && peer.initiator) {
          this._freshRestart(pid);
        } else if (state === 'disconnected' && peer.initiator) {
          clearTimeout(peer.timers.disconnectedTimer);
          peer.timers.disconnectedTimer = setTimeout(() => {
            try {
              if (pc.connectionState === 'disconnected') {
                if (this.peers.get(pid) === peer) this._freshRestart(pid);
              }
            } catch (err) {
              console.warn('[rtc]', pid, err);
            }
          }, 6000);
        }
      } catch (err) {
        console.warn('[rtc]', pid, err);
      }
    };

    this.peers.set(pid, peer);
    return peer;
  }

  /**
   * Wait for ICE gathering to complete or timeout.
   * @param {RTCPeerConnection} pc
   * @returns {Promise<void>}
   */
  _waitGather(pc) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }

      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          pc.removeEventListener('icegatheringstatechange', onGather);
          resolve();
        }
      };

      const onGather = () => {
        if (pc.iceGatheringState === 'complete') finish();
      };

      pc.addEventListener('icegatheringstatechange', onGather);
      setTimeout(finish, 2500);
    });
  }

  /**
   * Attach local tracks to peer transceivers.
   * @param {{pc:RTCPeerConnection}} peer
   */
  _attachLocal(peer) {
    try {
      for (const t of peer.pc.getTransceivers()) {
        if (t.stopped || !t.receiver || !t.receiver.track) continue;
        const kind = t.receiver.track.kind;
        const localTrack = (this.localStream && this.localStream.getTracks().find((x) => x.kind === kind)) || null;
        if (t.sender.track !== localTrack) t.sender.replaceTrack(localTrack).catch(() => {});
      }
    } catch (err) {
      console.warn('[rtc]', 'attach', err);
    }
  }

  /**
   * Apply video encoding parameters.
   * @param {{pc:RTCPeerConnection}} peer
   */
  _applyEncoding(peer) {
    try {
      const sender = peer.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (!sender) return;
      const p = sender.getParameters();
      p.encodings = p.encodings?.length ? p.encodings : [{}];
      p.encodings[0].maxBitrate = this.maxBitrate;
      p.degradationPreference = 'maintain-resolution';
      sender.setParameters(p).catch(() => {});
    } catch (err) {
      console.warn('[rtc]', 'encoding', err);
    }
  }

  /**
   * Create and send an offer.
   * @param {string} pid
   * @param {{iceRestart?:boolean}} [opts]
   */
  async _offer(pid, opts = {}) {
    const peer = this._ensurePeer(pid);
    if (!peer.initiator) return;

    try {
      clearTimeout(peer.timers.offerRetryTimer);
      peer.lastOfferAt = Date.now();

      if (peer.pc.signalingState === 'have-local-offer') await peer.pc.setLocalDescription({ type: 'rollback' }).catch(() => {});

      const offer = await peer.pc.createOffer(opts.iceRestart ? { iceRestart: true } : undefined);
      await peer.pc.setLocalDescription(offer);

      await this._waitGather(peer.pc);

      dlog('send offer', pid.slice(0, 6), peer.sid);
      await this.send(pid, { type: 'description', sid: peer.sid, description: peer.pc.localDescription.toJSON() });

      peer.timers.offerRetryTimer = setTimeout(() => {
        try {
          if (peer.pc.signalingState === 'have-local-offer') {
            if (this.peers.get(pid) === peer) this._freshRestart(pid);
          }
        } catch (err) {
          console.warn('[rtc]', pid, err);
        }
      }, 25000); // offer->answer can take 2x ICE gather + 2 mailbox polls on slow machines
    } catch (err) {
      console.warn('[rtc]', pid, err);
    }
  }

  /**
   * Close a peer and clean up.
   * @param {string} pid
   */
  _closePeer(pid) {
    const peer = this.peers.get(pid);
    if (!peer) return;

    try {
      clearTimeout(peer.timers.offerRetryTimer);
      clearTimeout(peer.timers.disconnectedTimer);
      peer.dc.close();
      peer.pc.close();
    } catch (err) {
      console.warn('[rtc]', pid, err);
    }

    this.peers.delete(pid);
    this.onPeerState(pid, 'closed');
  }

  /**
   * Handle a signaling message from a remote peer.
   * @param {string} fromPid
   * @param {object} data
   */
  handleSignal(fromPid, data) {
    return this._enqueue(fromPid, () => this._handleSignal(fromPid, data));
  }

  async _handleSignal(fromPid, data) {
    dlog('recv', fromPid.slice(0, 6), data && data.type, data && data.description && data.description.type, data && data.sid, 'have', this.peers.get(fromPid)?.sid, this.peers.get(fromPid)?.remoteSid);
    if (data && data.type === 'hello') {
      // Non-initiator (re)joined: start a fresh connection from our side.
      if (this.selfPid < fromPid) {
        const existing = this.peers.get(fromPid);
        // Skip if we offered very recently (normal first join): that offer is still in flight.
        if (!existing || Date.now() - existing.lastOfferAt > 5000) this.restartPeer(fromPid);
      }
      return;
    }
    if (!data || data.type !== 'description') return;

    try {
      const desc = data.description;
      let peer = this.peers.get(fromPid);

      if (desc.type === 'offer') {
        if (peer && peer.initiator) return; // We are the initiator, ignore their offer.
        if (peer && peer.remoteSid === data.sid && peer.pc.remoteDescription) return; // duplicate
        if (peer && (peer.remoteSid !== data.sid || peer.pc.remoteDescription)) {
          this._closePeer(fromPid); // remote reloaded: fresh pc (DTLS fingerprint changed)
          peer = null;
        }
        if (!peer) {
          peer = this._ensurePeer(fromPid);
        }
        peer.remoteSid = data.sid || null;

        if (peer.pc.signalingState !== 'stable') {
          await peer.pc.setLocalDescription({ type: 'rollback' });
        }

        try {
          await peer.pc.setRemoteDescription(desc);
        } catch (err) {
          console.warn('[rtc]', fromPid, 'offer rejected, recreating pc', err && err.message);
          this._closePeer(fromPid);
          peer = this._ensurePeer(fromPid);
          peer.remoteSid = data.sid || null;
          await peer.pc.setRemoteDescription(desc);
        }

        for (const t of peer.pc.getTransceivers()) {
          t.direction = 'sendrecv';
        }

        this._attachLocal(peer);

        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);

        await this._waitGather(peer.pc);

        await this.send(fromPid, { type: 'description', sid: data.sid, description: peer.pc.localDescription.toJSON() });
      } else if (desc.type === 'answer') {
        if (!peer) return;
        if (data.sid && data.sid !== peer.sid) return; // answer to an old session
        if (peer.pc.signalingState !== 'have-local-offer') return;

        clearTimeout(peer.timers.offerRetryTimer);
        try {
          await peer.pc.setRemoteDescription(desc);
        } catch (err) {
          console.warn('[rtc]', fromPid, 'answer rejected, restarting', err && err.message);
          this._freshRestart(fromPid);
        }
      }
    } catch (err) {
      console.warn('[rtc]', fromPid, err);
    }
  }

  /**
   * Sync the mesh with a list of peer pids.
   * @param {string[]} peerPids
   */
  sync(peerPids) {
    const toClose = [];
    for (const [pid] of this.peers) {
      if (!peerPids.includes(pid)) toClose.push(pid);
    }

    for (const pid of toClose) {
      this._closePeer(pid);
    }

    for (const pid of peerPids) {
      if (pid === this.selfPid) continue;
      const peer = this._ensurePeer(pid);
      // Hello once per page lifetime per remote: tells an initiator that we (re)loaded. Per-peer flags
      // would re-send after every pc recreation and make the initiator restart in a loop.
      if (!peer.initiator && !(this._helloSent ||= new Set()).has(pid)) {
        this._helloSent.add(pid);
        this.send(pid, { type: 'hello' }).catch((err) => console.warn('[rtc]', pid, err));
      }
      if (peer.initiator && !peer.lastOfferAt) {
        peer.lastOfferAt = Date.now(); // mark immediately so the next sync doesn't double-offer
        this._enqueue(pid, () => this._offer(pid));
      }
    }
  }

  /**
   * Set the local media stream and attach to all peers.
   * @param {MediaStream} stream
   */
  setLocalStream(stream) {
    this.localStream = stream;
    for (const [pid, peer] of this.peers) {
      this._attachLocal(peer);
    }
  }

  /**
   * Send data to a specific peer.
   * @param {string} pid
   * @param {object} obj
   * @returns {boolean}
   */
  sendData(pid, obj) {
    const peer = this.peers.get(pid);
    if (!peer || peer.dc.readyState !== 'open') return false;
    try {
      peer.dc.send(JSON.stringify(obj));
      return true;
    } catch (err) {
      console.warn('[rtc]', pid, err);
      return false;
    }
  }

  /**
   * Broadcast data to all open peers.
   * @param {object} obj
   */
  broadcast(obj) {
    for (const [pid] of this.peers) {
      this.sendData(pid, obj);
    }
  }

  /**
   * Restart a peer connection.
   * @param {string} pid
   */
  /** Initiator: replace the pc entirely (new session id) instead of renegotiating. Max 8 per minute. */
  _freshRestart(pid) {
    const now = Date.now();
    const hist = (this._restarts ||= new Map()).get(pid) || [];
    const recent = hist.filter((t) => now - t < 60000);
    if (recent.length >= 8) return;
    recent.push(now);
    this._restarts.set(pid, recent);
    this.restartPeer(pid);
  }

  restartPeer(pid) {
    dlog('restart', pid.slice(0, 6));
    this._closePeer(pid);
    const peer = this._ensurePeer(pid);
    if (peer.initiator) {
      peer.lastOfferAt = Date.now();
      // Called from inside the queue (hello) or outside; offer after current work either way.
      setTimeout(() => this._enqueue(pid, () => this._offer(pid)), 0);
    }
  }

  /**
   * Close all peers.
   */
  close() {
    for (const [pid] of [...this.peers.keys()]) {
      this._closePeer(pid);
    }
  }

  /**
   * Get stats for all peers.
   * @returns {{pid:string, state:string, initiator:boolean}[]}
   */
  stats() {
    const out = [];
    for (const [pid, peer] of this.peers) {
      out.push({ pid, state: peer.pc.connectionState, initiator: peer.initiator });
    }
    return out;
  }
}
