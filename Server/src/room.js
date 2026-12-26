import { RULES, nearby } from './match.js';

const countdownMs = 5000;

function clean(value) {
  return value.toWellFormed().normalize('NFC')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu, ' ').trim();
}

// Each browser owns one membership for the round. Only confirmed members get fighters.
export class Room {
  members = new Map();
  deadline = null;
  notice = '';
  nextId = 1;

  constructor(match) {
    this.match = match;
  }

  get waiting() { return !this.started && this.deadline === null; }
  get started() { return this.match.players.length > 0; }
  get roster() { return [...this.members.values()].filter(m => m.nickname); }

  enter(token) {
    let member = this.members.get(token);
    if (!member) {
      member = {id:this.waiting ? this.nextId++ : 0, nickname:'', victoryLine:'',
        watching:0, player:null};
      this.members.set(token, member);
    }
    member.online = true;
    if (member.player) member.player.online = true;
    return member;
  }

  leave(member) {
    member.online = false;
    if (member.player) member.player.online = false;
  }

  start(now) {
    if (!this.waiting || this.roster.length < 2) return false;
    this.notice = '';
    this.deadline = now + countdownMs;
    return true;
  }

  save(member, request, now) {
    if (!member.id || this.started || (this.deadline !== null && now >= this.deadline)) return 'closed';
    const {nickname, victoryLine} = request;
    if (typeof nickname !== 'string' || typeof victoryLine !== 'string' ||
        nickname.length > RULES.nameLimit || victoryLine.length > RULES.lineLimit) return 'invalid';
    const name = clean(nickname);
    const hasName = /[^\s\p{Default_Ignorable_Code_Point}]/u.test(name);
    if (hasName && !member.nickname && this.roster.length >= RULES.capacity) return 'full';
    member.nickname = hasName ? name : '';
    member.victoryLine = clean(victoryLine);
    return 'saved';
  }

  step(now) {
    if (this.started) return this.match.step();
    if (this.deadline === null || now < this.deadline) return;
    this.deadline = null;
    const roster = this.roster;
    if (roster.length < 2) {
      this.notice = '참가자가 2명 미만이라 대기실을 다시 열었습니다.';
      for (const m of this.members.values()) if (!m.id) m.id = this.nextId++;
      return;
    }
    for (const member of roster) {
      member.player = this.match.join(member);
      member.player.online = member.online;
    }
  }

  snapshot(now) {
    const state = this.match.snapshot();
    const roster = this.started ? null : this.roster;
    const full = roster?.length === RULES.capacity;
    let entering = 0, spectators = 0;
    for (const member of this.members.values()) {
      if (!member.online || member.nickname) continue;
      if (member.id && !this.started && !full) entering++;
      else spectators++;
    }
    if (roster) {
      state.phase = this.waiting ? 'waiting' : 'countdown';
      state.remaining = this.waiting ? 0 : Math.max(1, Math.ceil((this.deadline - now) / 1000));
      state.notice = this.notice;
      state.roster = roster.map(({id, nickname, online}) => ({id, nickname, online}));
      state.count = state.roster.length;
    }
    state.canJoin = this.waiting && state.count < RULES.capacity;
    return {...state, entering, spectators};
  }

  view(state, member) {
    const {roster, ...shared} = state;
    if (roster) return {...shared, editable:!!member.id && (!!member.nickname || state.count < RULES.capacity),
      selfId:member.id,
      registered:!!member.nickname, watching:0, record:null};
    const self = member.player || member;
    return {...nearby(shared, self), selfId:member.player?.id || 0};
  }
}
