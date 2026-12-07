import { REST, Routes } from 'discord.js';
import { builtInCommands } from './commands.js';
import { required, snowflake, configuredGuildIds } from './config.js';

try {
  const applicationId = snowflake('DISCORD_APPLICATION_ID');
  const ids=configuredGuildIds(),selected=process.argv.slice(2);
  if(selected.length>1||selected[0]&&!ids.includes(selected[0]))throw new Error('CHOOSE_CONFIGURED_GUILD_ID');
  const guildIds=selected[0]?[selected[0]]:ids;
  const rest = new REST({ version: '10' }).setToken(required('DISCORD_TOKEN'));
  // Upsert these commands individually, preserving unrelated commands.
  for(const guildId of guildIds) for (const command of builtInCommands) {
    await rest.post(Routes.applicationGuildCommands(applicationId, guildId), {
      body: command.toJSON(),
    });
  }
  console.log('Registered /ping, /staff-check, /staff-access, /warn, /case, /timeout, /untimeout, /ban, and /unban in the configured server(s).');
} catch {
  console.error('Command registration failed. Check the application/configured server IDs, token, installation, and network access.');
  process.exitCode = 1;
}
