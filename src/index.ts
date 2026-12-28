import {createModmail} from './modmail-discord.js';
import {createServer} from 'node:http';
import {Client,Events,GatewayIntentBits,MessageFlags,Partials} from 'discord.js';
import pg from 'pg';
import {configuredGuildIds,port,required} from './config.js';
import {dashboardConfig} from './web-security.js';
import {createGuildRuntime} from './guild-runtime.js';
import {createMultiServerDashboard} from './multi-server-web.js';
import {routeGuildPacket,initializeConfiguredGuilds} from './guild-routing.js';

async function main():Promise<void>{
 const token=required('DISCORD_TOKEN'),guildIds=configuredGuildIds(),listenPort=port();
 const pool=new pg.Pool({connectionString:required('DATABASE_URL'),max:Math.max(5,Math.min(20,guildIds.length*5)),connectionTimeoutMillis:5000,idleTimeoutMillis:30000,query_timeout:5000});
 const communityEvents=process.env.COMMUNITY_EVENTS_ENABLED==='true';
 const memberEvents=communityEvents||process.env.WELCOME_EVENTS_ENABLED==='true'||process.env.ACTION_LOG_EVENTS_ENABLED==='true';
 const client=new Client({partials:[Partials.Channel],intents:[GatewayIntentBits.DirectMessages,GatewayIntentBits.Guilds,GatewayIntentBits.GuildMessages,GatewayIntentBits.GuildMessageReactions,GatewayIntentBits.MessageContent,...(memberEvents?[GatewayIntentBits.GuildMembers]:[]),...(communityEvents?[GatewayIntentBits.GuildVoiceStates]:[])]});
 let stopping=false,webConfig:ReturnType<typeof dashboardConfig>;
 try{webConfig=dashboardConfig(process.env);}catch{console.error('Dashboard configuration is invalid; dashboard sign-in is disabled.');}
 const runtimes=new Map<string,ReturnType<typeof createGuildRuntime>>();
 let dashboard:ReturnType<typeof createMultiServerDashboard>|undefined;
 const modmail=createModmail(client,pool,guildIds,token,()=>!stopping&&client.isReady());
 client.on(Events.MessageCreate,message=>{void modmail.message(message).catch(()=>console.error('A Modmail message could not be processed.'));});
 const server=createServer((request,response)=>{
  if(request.url!=='/healthz'){if(dashboard)void dashboard(request,response);else response.writeHead(503).end('Starting');return;}
  void(async()=>{let databaseReady=false;try{await pool.query('SELECT 1');databaseReady=true;}catch{}
   const ready=!stopping&&client.isReady()&&databaseReady;
   response.writeHead(ready?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({status:ready?'ready':'unavailable'}));
  })().catch(()=>response.destroy());
 });
 async function shutdown(exitCode:number){
  if(stopping)return;stopping=true;const deadline=setTimeout(()=>process.exit(exitCode||1),10000);deadline.unref();
  const stopped=await Promise.allSettled([modmail.stop(),...[...runtimes.values()].map(r=>r.stop())]);
  if(stopped.some(r=>r.status==='rejected'))console.error('A server worker could not finish shutdown; review saved work after restart.');
  await client.destroy();await Promise.allSettled([pool.end(),new Promise<void>(resolve=>server.close(()=>resolve()))]);process.exitCode=exitCode;
 }
 const safeCode=(error:unknown)=>{const code=error&&typeof error==='object'&&'code'in error?String(error.code):'UNAVAILABLE';return /^[A-Za-z0-9_]{1,40}$/.test(code)?code:'UNAVAILABLE';};
 pool.on('error',error=>console.error(`PostgreSQL connection error; code=${safeCode(error)}.`));
 client.on(Events.Error,error=>console.error(`Discord client error; code=${safeCode(error)}.`));
 client.once(Events.ClientReady,()=>{for(const r of runtimes.values())r.setConnected(true);console.log(`Maru is connected to Discord for ${guildIds.length} configured server(s).`);});
 const shard=(id:number,connected:boolean)=>{for(const r of runtimes.values())if(r.shardId()===id)r.setConnected(connected);};
 client.on(Events.ShardDisconnect,(_event,id)=>shard(id,false));
 client.on(Events.ShardReconnecting,id=>shard(id,false));
 client.on(Events.ShardResume,id=>shard(id,true));
 client.on(Events.GuildUnavailable,guild=>runtimes.get(guild.id)?.setConnected(false));
 client.on(Events.GuildDelete,guild=>runtimes.get(guild.id)?.setConnected(false));
 client.on(Events.GuildAvailable,guild=>runtimes.get(guild.id)?.setConnected(true));
 client.on(Events.GuildCreate,guild=>runtimes.get(guild.id)?.setConnected(true));
 client.on(Events.VoiceStateUpdate,(_old,state)=>runtimes.get(state.guild.id)?.voiceChanged());
 client.on(Events.Raw,packet=>{if(stopping)return;try{routeGuildPacket(runtimes,packet);}catch{console.error('A server event could not be processed.');}});
 client.on(Events.InteractionCreate,async interaction=>{
  if(stopping)return;try{if(await modmail.interaction(interaction))return;}catch{console.error('A Modmail interaction could not be completed.');return;}const r=interaction.guildId?runtimes.get(interaction.guildId):undefined;
  if(!r||!r.ready()){if(interaction.isRepliable())try{await interaction.reply({content:'This server is not configured or is temporarily unavailable.',flags:MessageFlags.Ephemeral});}catch{}return;}
  try{await r.interaction(interaction);}catch{console.error('A server interaction could not be completed.');}
 });
 process.once('SIGTERM',()=>void shutdown(0));process.once('SIGINT',()=>void shutdown(0));
 let stage='PostgreSQL connection';
 try{
  await pool.query('SELECT 1');console.log('PostgreSQL connection verified.');
  stage='server initialization';
  await initializeConfiguredGuilds(pool,guildIds);
  for(const guildId of guildIds){
   runtimes.set(guildId,createGuildRuntime({client,pool,guildId,token,communityEvents,memberEvents,webConfig,modmail:{deps:modmail.deps,verify:modmail.verify},isStopping:()=>stopping}));
  }
  dashboard=createMultiServerDashboard({pool,config:webConfig,guilds:[...runtimes.values()].map(r=>r.dashboardOptions)});
  stage='HTTP health server';await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(listenPort,'0.0.0.0',resolve);});
  stage='Discord login';await client.login(token);
 }catch(error){console.error(`Startup failed at ${stage}; code=${safeCode(error)}.`);await shutdown(1);}
}
main().catch(()=>{console.error('Maru could not start. Check required environment settings.');process.exitCode=1;});
