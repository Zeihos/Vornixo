'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createGame,RECIPES}=require('../server.js');

function setup(twoBases=false){
  const now=Date.now()/1000,game=createGame();
  function coreForPlayer(name,key,x,y){
    const player=game.addPlayer(name);
    player.profileKey=key.repeat(64);
    player.x=x;player.y=y;
    player.lastAction=-1000;player.lastBuild=-1000;
    const initial=game.g.buildings.filter(b=>b.type==='core').length;
    for(const [dx,dy] of [[0,0],[54,0],[-54,0],[0,54],[0,-54],[108,0],[0,108],[-108,0],[54,54],[-54,-54],[162,0],[0,162]]){
      player.lastAction=-1000;player.lastBuild=-1000;
      game.action(player,{action:'build',build:'core',x:x+dx,y:y+dy},now);
      const cores=game.g.buildings.filter(b=>b.type==='core');
      if(cores.length>initial)return {player,core:cores.at(-1),cycle:game.g.cycles.get(cores.at(-1).id)};
    }
    throw Error('Could not create a core');
  }
  const a=coreForPlayer('Alpha','a',600,594);
  const b=twoBases?coreForPlayer('Bravo','b',2592,1782):null;
  return {game,a,b,now};
}
function prepareNight(game,base,wave,now){
  base.cycle.phase='night';
  base.cycle.wave=wave;
  base.cycle.phaseEnds=now+35;
  base.cycle.remainingSpawns=0;
  base.cycle.nextSpawn=now+10;
  base.cycle.lastObservedAt=now;
  game.g.primaryChanged=true;
}

test('завершённая волна переходит в день и сохраняется без повторной награды',()=>{
  const {game,a,now}=setup();
  prepareNight(game,a,3,now);
  const initialGold=a.player.gold,initialScore=a.player.score;
  game.update(.05,now+.1);
  assert.equal(a.cycle.phase,'day');
  assert.equal(game.g.phase,'day','legacy HUD must reflect the completed primary wave');
  assert.equal(a.core.stats.wavesCleared,1);
  assert.equal(a.player.gold,initialGold+18+3*4+120,'third-wave achievement is granted once');
  assert.equal(a.player.score,initialScore+300);
  assert.equal(a.player.stats.bestWave,3);
  game.update(.05,now+.2);
  game.update(.05,now+.3);
  assert.equal(a.core.stats.wavesCleared,1,'must not pay again after another tick');
  assert.equal(a.player.gold,initialGold+150);
  assert.equal(a.player.score,initialScore+300);
  const saved=game.exportWorld(now+.3);
  assert.equal(saved.schema,7);
  assert.equal(saved.phase,'day');
  assert.equal(saved.cycles.find(c=>c.id===a.core.id).phase,'day');
  const loaded=createGame({world:saved});
  assert.equal(loaded.g.cycles.get(a.core.id).phase,'day');
  assert.equal(loaded.g.buildings.find(b=>b.id===a.core.id).stats.wavesCleared,1);
});

test('завершение волн сразу у двух баз выдаёт каждой собственную награду только раз',()=>{
  const {game,a,b,now}=setup(true);
  prepareNight(game,a,2,now);
  prepareNight(game,b,5,now);
  const aGold=a.player.gold,bGold=b.player.gold;
  game.update(.05,now+.1);
  assert.equal(a.cycle.phase,'day');
  assert.equal(b.cycle.phase,'day');
  assert.equal(a.core.stats.wavesCleared,1);
  assert.equal(b.core.stats.wavesCleared,1);
  assert.equal(a.player.gold,aGold+26);
  assert.equal(b.player.gold,bGold+38+120);
  assert.equal(a.player.score,200);
  assert.equal(b.player.score,500);
  game.update(.05,now+.2);
  assert.equal(a.player.gold,aGold+26);
  assert.equal(b.player.gold,bGold+38+120);
  assert.equal(a.core.stats.wavesCleared,1);
  assert.equal(b.core.stats.wavesCleared,1);
  assert.equal(game.g.wave,2,'primary base wave still reflects its own count');
});

test('ночь не заканчивается, пока остались живые враги или ещё запланированные появления',()=>{
  const {game,a,now}=setup();
  prepareNight(game,a,6,now);
  a.cycle.remainingSpawns=2;
  game.g.primaryChanged=true;
  game.update(.05,now+.1);
  assert.equal(a.cycle.phase,'night');
  assert.equal(a.core.stats.wavesCleared,0);
  a.cycle.remainingSpawns=0;
  const e={id:game.g.nextId++,baseId:a.core.id,kind:'normal',
    x:a.core.x+400,y:a.core.y+300,hp:100,maxHp:100,speed:45,damage:10,
    lastAttack:now,slowUntil:0,burnUntil:0,lastBurn:now,lastHeal:now};
  game.g.enemies.push(e);
  game.g.primaryChanged=true;
  game.update(.05,now+.2);
  assert.equal(a.cycle.phase,'night');
  assert.equal(a.core.stats.wavesCleared,0);
  e.hp=0;
  game.update(.05,now+.3);
  assert.equal(a.cycle.phase,'day');
  assert.equal(a.core.stats.wavesCleared,1);
});

test('база без защитника не получает награду за ночную волну, но завершается после входа',()=>{
  const {game,a,now}=setup();
  prepareNight(game,a,1,now);
  game.removePlayer(a.player.id);
  game.update(.05,now+.2);
  assert.equal(a.cycle.phase,'night');
  assert.equal(a.cycle.paused,true);
  assert.equal(a.core.stats.wavesCleared,0);
  const returning=game.addPlayer('Alpha');returning.profileKey=a.player.profileKey;
  const gold=returning.gold;
  game.update(.05,now+.3);
  assert.equal(a.cycle.paused,false);
  assert.equal(a.cycle.phase,'day');
  assert.equal(returning.gold,gold+22);
  assert.equal(a.core.stats.wavesCleared,1);
});

test('ИИ выбирает ближайшую преграду и не атакует дальнюю вместо неё',()=>{
  const {game,a,now}=setup();
  const recipe=RECIPES.wall;
  const makeWall=(x,y)=>({id:game.g.nextId++,baseId:a.core.id,type:'wall',
    x,y,level:1,hp:recipe.hp,maxHp:recipe.hp,lastShot:0,lastSpikes:0});
  const near=makeWall(a.core.x+215,a.core.y+20);
  const far=makeWall(a.core.x+250,a.core.y+20);
  game.g.buildings.push(near,far);
  game.g.enemies.push({id:game.g.nextId++,baseId:a.core.id,kind:'normal',
    x:a.core.x+200,y:a.core.y+20,hp:90,maxHp:90,speed:50,damage:10,
    lastAttack:0,slowUntil:0,burnUntil:0,lastBurn:0,lastHeal:0});
  game.g.primaryChanged=true;
  game.update(.05,now+.1);
  assert.ok(near.hp<near.maxHp,'closest wall should receive damage');
  assert.equal(far.hp,far.maxHp,'farther wall stays intact');
});
