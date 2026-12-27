// Room-local statistics for the public display. Never copy these into a phone view.
const schools = {hwasan:'화산파',shaolin:'소림',tang:'사천당가'};

export class Broadcast {
  lastTick = 0;
  firstKill = false;
  events = [];
  sequence = 0;
  runs = new Map();
  victims = new Map();
  samples = [];
  cheers = new Map();
  cooldowns = new WeakMap();
  leaders = [];
  remaining = {};
  focus = null;
  best = null;

  constructor(rules, previousName) {
    this.second = 1000 / rules.tickMs;
    this.previousName = previousName;
    this.interval = this.second;
  }

  // Five fixed slots in phone button order. Never retain reactions in snapshots.
  reactions = null;

  react(match, member, counts) {
    const self = member.player || member;
    if (!match.tick || match.result || self.hp || !self.watching ||
        !Array.isArray(counts) || counts.length !== 5 ||
        !counts.every(n => Number.isInteger(n) && n >= 0 && n <= 40) || !counts.some(Boolean)) return false;
    this.reactions ??= [0,0,0,0,0];
    counts.forEach((n,i) => { this.reactions[i] += n; });
    return true;
  }

  takeReactions() {
    const counts = this.reactions;
    this.reactions = null;
    return counts;
  }

  cheer(match, member, target) {
    const self = member.player || member;
    if (!match.tick || match.result || self.hp || self.watching !== target ||
        !match.players.some(p=>p.id===target && p.hp) || this.cooldowns.get(member)>match.tick) return false;
    this.cooldowns.set(member,match.tick+5*this.second);
    this.cheers.set(target,(this.cheers.get(target)||0)+1);
    return true;
  }

  observe(match) {
    const {players,tick,result,credits} = match;
    if (tick <= this.lastTick) return;
    this.lastTick = tick;
    if (tick===1 || tick%this.interval===0 || result) {
      this.samples.push({tick,hp:players.map(p=>p.hp)});
      if (this.samples.length>240) {
        this.samples=this.samples.filter((s,i)=>!(i%2) || s.tick===tick);
        this.interval*=2;
      }
    }
    const byId = new Map(players.map(p=>[p.id,p]));
    const alive = players.filter(p=>p.hp);
    const candidates = [];
    const add = (score,id,title,detail='') => candidates.push({tick,id,title,detail,score});
    const deaths = match.tickHits.filter(h=>!h.hp);
    if (deaths.length || tick===1) {
      for (const h of deaths) {
        if (this.leaders.includes(h.to)) add(81,h.to,'킬 선두 탈락',h.from ? byId.get(h.from).nickname+'에게 패배' : '환경 피해');
      }
      const high = Math.max(0,...alive.map(p=>p.kills));
      this.leaders = high ? alive.filter(p=>p.kills===high).map(p=>p.id) : [];
      for (const [key,name] of Object.entries(schools)) {
        const left = alive.filter(p=>p.augment===key);
        const before = this.remaining[key] ?? players.filter(p=>p.augment===key).length;
        this.remaining[key] = left.length;
        if (before>1 && left.length===1) add(62,left[0].id,name+' 최후의 1인');
        if (before && !left.length) add(52,0,name+' 전원 탈락');
      }
    }
    for (const {id,target,from,to,skill,total} of credits) {
      const victims = this.victims.get(id) || [];
      victims.push({tick,target});
      this.victims.set(id,victims);
      const run = (this.runs.get(id)||[]).filter(t=>tick-t<3*this.second);
      run.push(tick);
      this.runs.set(id,run);
      if (!this.firstKill) add(73,id,'첫 처치',byId.get(target).nickname);
      this.firstKill = true;
      // Prefer the narrowest escape, particularly in the closing exchanges.
      if (from>0 && from<=byId.get(id).maxHp*.1 && to>from)
        add(100+(alive.length<=8 ? 10 : 0)+1/from,id,'기사회생','HP '+from+' → '+to);
      if (run.length>=2) add(run.length>=3?78:56,id,run.length>=3?'파죽지세':'일거양득',run.length+'연속 처치');
      if (total===5 || total===10) add(total===10?90:68,id,total===10?'천하무쌍':'강호의 고수',total+'킬');
      if (skill==='S11') add(76,id,'벽을 부수는 일격','파벽장');
      if (skill==='TU3') add(75,id,'만천화우','마무리 일격');
      if (['HU1','HU2','HU3'].includes(skill)) add(74,id,'피어나는 매화','필살기 처치');
      if (skill==='SU1') add(74,id,'백팔나한권','필살기 처치');
      if (['poison','T04','T05'].includes(skill)) add(65,id,'죽음의 맹독','독 폭발로 처치');
      add(20,id,'처치',byId.get(target).nickname);
    }
    for (const c of match.cues)
      if (c.start===tick && c.kind==='H07Parry' && c.guards===0) add(60,c.owner,'완벽한 검막','패링 3회');
    for (const p of players) {
      let poison=0;
      for (const f of p.recentFeedback) {
        if (f.kind==='counter' && f.value>=3) add(66,p.id,'일당백',f.value+'명 밀어냄');
        if (f.value>0 && ['T04','T05','poison'].includes(f.kind)) poison++;
      }
      if (poison>=2) add(64,p.id,'독이 퍼진다','독 폭발 '+poison+'회');
    }
    candidates.sort((a,b)=>b.score-a.score);
    const main=candidates[0];
    if (main) {
      main.seq=++this.sequence;
      this.events.unshift(main);
      this.events.length=Math.min(3,this.events.length);
      if (!this.best || main.score>this.best.score) this.best=main;
      // Reserve the headline for exceptional plays. A late clutch may break a routine banner.
      if (main.score>=56 && (!this.focus || tick-this.focus.tick>=4*this.second ||
          (main.score>=110 && this.focus.score<110))) this.focus=main;
    }
    if (result?.winner) {
      const index=players.findIndex(p=>p.id===result.winner);
      this.finish={hp:this.samples.map(s=>[s.tick,s.hp[index]]),victims:this.victims.get(result.winner)||[]};
    }
  }

  view(match) {
    const players=match.players;
    const defending=this.previousName && players.filter(p=>!p.bot && p.nickname===this.previousName);
    return {
      kills:players.map(p=>p.kills),events:this.events,
      focus:this.focus && match.tick-this.focus.tick<2.5*this.second ? this.focus : null,
      cheers:Object.fromEntries(this.cheers),
      previousName:this.previousName, defender:defending?.length===1?defending[0].id:0,
      ...(match.result && {best:this.best,finish:this.finish})
    };
  }
}
