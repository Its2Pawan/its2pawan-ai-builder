'use strict';
/**
 * Its2Pawan AI Builder — project generators.
 * generateProjectFiles({ type, name, prompt }) -> [{ path, content }]
 * Real, runnable starter projects customized from the prompt:
 * the project name is baked in and every command detected in the
 * prompt becomes a real registered command.
 */

const KNOWN_COMMANDS = [
  'heal', 'fly', 'spawn', 'home', 'kit', 'bal', 'ping', 'help', 'level',
  'economy', 'shop', 'warp', 'god', 'feed', 'clear', 'ban', 'kick', 'mute',
  'warn', 'ticket', 'rank', 'music', 'play', 'skip', 'queue', 'info',
  'profile', 'work', 'daily',
];

const COMMAND_DESCRIPTIONS = {
  heal: 'Restore your health to full',
  fly: 'Toggle flight mode',
  spawn: 'Teleport to spawn',
  home: 'Teleport to your home',
  kit: 'Claim a starter kit',
  bal: 'Check your balance',
  ping: 'Check latency / bot responsiveness',
  help: 'Show the help menu',
  level: 'Show your current level and XP',
  economy: 'Open the economy overview',
  shop: 'Open the shop',
  warp: 'Teleport to a warp',
  god: 'Toggle god mode',
  feed: 'Restore your hunger',
  clear: 'Clear your inventory / messages',
  ban: 'Ban a player/member',
  kick: 'Kick a player/member',
  mute: 'Mute a player/member',
  warn: 'Warn a player/member',
  ticket: 'Open a support ticket',
  rank: 'Show your rank',
  music: 'Music controls',
  play: 'Play a song',
  skip: 'Skip the current song',
  queue: 'Show the music queue',
  info: 'Show information',
  profile: 'Show your profile',
  work: 'Work to earn currency',
  daily: 'Claim your daily reward',
};

const STOPWORDS = new Set([
  'for', 'with', 'that', 'the', 'and', 'a', 'an', 'to', 'of', 'in', 'on',
  'create', 'make', 'add', 'build', 'please', 'named', 'called', 'like',
  'such', 'as', 'etc', 'system', 'feature', 'features', 'plugin', 'bot',
  // Hinglish filler so "command ke saath" / "command banao" yield nothing.
  'ke', 'ka', 'ki', 'ko', 'aur', 'saath', 'chahiye', 'banao', 'wala',
  'wali', 'hai', 'ho', 'me', 'mein', 'par', 'se', 'bhi', 'ek', 'ye',
  'wo', 'is', 'us', 'kar', 'karo', 'dena', 'do', 'liye', 'hona',
]);

function slugify(name) {
  const slug = String(name == null ? '' : name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  return slug || 'my-project';
}

function pascalCase(name) {
  const parts = slugify(name).split('-').filter(Boolean);
  const out = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  return /^[A-Za-z]/.test(out) ? out : 'Project' + out;
}

/** Java package segment: lowercase alphanumerics only, never starts with a digit. */
function javaSlug(name) {
  let s = slugify(name).replace(/-/g, '');
  if (!/^[a-z]/.test(s)) s = 'p' + s;
  return s;
}

function isValidCommand(word) {
  return /^[a-z][a-z0-9_-]{1,20}$/.test(word) && !STOPWORDS.has(word);
}

/**
 * Detect commands from a prompt:
 *  - known command names mentioned anywhere ("heal aur fly chahiye")
 *  - words after "command(s)" ("commands: heal, fly", "command named warp")
 * Always includes help + ping. Order follows first appearance in the prompt.
 */
function detectCommands(prompt) {
  const text = String(prompt == null ? '' : prompt).toLowerCase();
  const found = new Map(); // command -> first index in prompt

  for (const cmd of KNOWN_COMMANDS) {
    const m = new RegExp('\\b' + cmd + '\\b').exec(text);
    if (m) found.set(cmd, m.index);
  }

  // "commands: alpha, beta and gamma" / "commands alpha beta" list form.
  const listRe = /\bcommands?\b\s*(?:named|called|:|=)?\s*([a-z][a-z0-9_,\s/-]*)/g;
  let m;
  while ((m = listRe.exec(text)) !== null) {
    const segment = m[1].split(/[.;\n]/)[0];
    const words = segment.split(/[^a-z0-9_-]+/).filter(Boolean);
    let taken = 0;
    for (const word of words) {
      if (taken >= 12) break;
      if (word === 'and' || word === 'aur') continue; // list separator
      if (STOPWORDS.has(word)) {
        if (taken > 0) break;
        continue;
      }
      if (!isValidCommand(word)) break;
      if (!found.has(word)) found.set(word, m.index + m[0].indexOf(word));
      taken += 1;
      // A plain sentence ("command for the player") should not swallow
      // the rest of the prompt: stop after the first word unless the
      // list was comma / "and" separated.
      if (!segment.includes(',') && !/\b(and|aur)\b/.test(segment)) break;
    }
  }

  const ordered = [...found.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([cmd]) => cmd);

  for (const base of ['help', 'ping']) {
    if (!ordered.includes(base)) ordered.push(base);
  }
  return ordered;
}

// ---------- escaping helpers ----------
function escXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escHtml(s) {
  return escXml(s).replace(/'/g, '&#39;');
}
function escJava(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\n/g, '\\n').replace(/\r/g, '');
}
function escYaml(s) {
  return "'" + String(s).replace(/'/g, "''").replace(/\n/g, ' ') + "'";
}
function descFor(cmd) {
  return COMMAND_DESCRIPTIONS[cmd] || ('Run the ' + cmd + ' command');
}
function cleanPrompt(prompt, fallback) {
  const p = String(prompt == null ? '' : prompt).replace(/\s+/g, ' ').trim();
  return p || fallback;
}
function truncate(s, n) {
  s = String(s);
  return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…';
}

function readme({ name, prompt, commands, runLines, structureLines }) {
  const lines = [
    '# ' + name,
    '',
    truncate(cleanPrompt(prompt, 'A project generated with Its2Pawan AI Builder.'), 300),
    '',
    '## Commands',
    '',
    ...commands.map((c) => '- `' + c + '` — ' + descFor(c)),
    '',
    '## Run',
    '',
    ...runLines,
    '',
    '## Structure',
    '',
    ...structureLines,
    '',
    '---',
    '',
    '<sub>Generated with Its2Pawan AI Builder · by Its2Pawan</sub>',
    '',
  ];
  return lines.join('\n');
}

// ============================================================
// 1. Paper plugin (Minecraft, Java 17, Maven, Paper API 1.21)
// ============================================================
function paperPlugin({ name, prompt, commands }) {
  const slug = slugify(name);
  const pkg = javaSlug(name);
  const pluginName = pascalCase(name);
  const mainClass = 'com.its2pawan.' + pkg + '.Main';

  const pom = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<project xmlns="http://maven.apache.org/POM/4.0.0"',
    '         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    '         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">',
    '    <modelVersion>4.0.0</modelVersion>',
    '',
    '    <groupId>com.its2pawan</groupId>',
    '    <artifactId>' + escXml(slug) + '</artifactId>',
    '    <version>1.0.0</version>',
    '    <packaging>jar</packaging>',
    '',
    '    <name>' + escXml(name) + '</name>',
    '    <description>' + escXml(truncate(cleanPrompt(prompt, name + ' Paper plugin'), 200)) + '</description>',
    '',
    '    <properties>',
    '        <java.version>17</java.version>',
    '        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>',
    '    </properties>',
    '',
    '    <repositories>',
    '        <repository>',
    '            <id>papermc</id>',
    '            <url>https://repo.papermc.io/repository/maven-public/</url>',
    '        </repository>',
    '    </repositories>',
    '',
    '    <dependencies>',
    '        <dependency>',
    '            <groupId>io.papermc.paper</groupId>',
    '            <artifactId>paper-api</artifactId>',
    '            <version>1.21.1-R0.1-SNAPSHOT</version>',
    '            <scope>provided</scope>',
    '        </dependency>',
    '    </dependencies>',
    '',
    '    <build>',
    '        <plugins>',
    '            <plugin>',
    '                <groupId>org.apache.maven.plugins</groupId>',
    '                <artifactId>maven-compiler-plugin</artifactId>',
    '                <version>3.13.0</version>',
    '                <configuration>',
    '                    <release>${java.version}</release>',
    '                </configuration>',
    '            </plugin>',
    '        </plugins>',
    '        <resources>',
    '            <resource>',
    '                <directory>src/main/resources</directory>',
    '                <filtering>true</filtering>',
    '            </resource>',
    '        </resources>',
    '    </build>',
    '</project>',
    '',
  ].join('\n');

  const pluginYml = [
    'name: ' + pluginName,
    'version: ${project.version}',
    'main: ' + mainClass,
    "api-version: '1.21'",
    'author: Its2Pawan',
    'description: ' + escYaml(truncate(cleanPrompt(prompt, name + ' Paper plugin'), 160)),
    'commands:',
    ...commands.flatMap((c) => [
      '  ' + c + ':',
      '    description: ' + escYaml(descFor(c)),
      '    usage: /' + c,
      '    permission: ' + slug + '.' + c,
    ]),
    'permissions:',
    ...commands.flatMap((c) => [
      '  ' + slug + '.' + c + ':',
      '    description: ' + escYaml('Allows using /' + c),
      '    default: true',
    ]),
    '',
  ].join('\n');

  const configYml = [
    '# ' + name + ' configuration',
    'prefix: "&8[&b' + pluginName + '&8]&r "',
    'messages:',
    '  player-only: "&cOnly players can use this command."',
    '  no-permission: "&cYou do not have permission to do that."',
    ...commands.map((c) => '  ' + c + ': ' + escYaml('&a' + descFor(c) + ' — done, {player}!')),
    '',
  ].join('\n');

  const registrations = commands
    .map((c) => '        register("' + c + '");')
    .join('\n');

  const mainJava = `package com.its2pawan.${pkg};

import java.util.Objects;
import org.bukkit.ChatColor;
import org.bukkit.Material;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * ${escJava(name)} — Paper plugin generated with Its2Pawan AI Builder.
 * Prompt: ${escJava(truncate(cleanPrompt(prompt, name), 160))}
 */
public final class Main extends JavaPlugin {

    @Override
    public void onEnable() {
        saveDefaultConfig();
${registrations}
        getLogger().info("${escJava(name)} enabled with ${commands.length} commands.");
    }

    @Override
    public void onDisable() {
        getLogger().info("${escJava(name)} disabled.");
    }

    private void register(String name) {
        Objects.requireNonNull(getCommand(name), "Command missing from plugin.yml: " + name)
                .setExecutor(new SimpleCommand(name));
    }

    private String message(String key, CommandSender sender) {
        String prefix = getConfig().getString("prefix", "");
        String body = getConfig().getString("messages." + key, "&aDone!");
        String text = (prefix + body).replace("{player}", sender.getName());
        return ChatColor.translateAlternateColorCodes('&', text);
    }

    /** One executor per command; behaviour switches on the command name. */
    private final class SimpleCommand implements CommandExecutor {
        private final String name;

        SimpleCommand(String name) {
            this.name = name;
        }

        @Override
        public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
            switch (name) {
                case "help" -> {
                    sender.sendMessage(message("help", sender));
                    sender.sendMessage(ChatColor.GRAY + "Commands: ${commands.map((c) => '/' + c).join(', ')}");
                }
                case "ping" -> {
                    int ping = sender instanceof Player player ? player.getPing() : 0;
                    sender.sendMessage(message("ping", sender).replace("{ping}", String.valueOf(ping))
                            + ChatColor.GRAY + " (" + ping + "ms)");
                }
                case "heal", "feed", "fly", "god", "clear", "spawn", "kit" -> {
                    if (!(sender instanceof Player player)) {
                        sender.sendMessage(message("player-only", sender));
                        return true;
                    }
                    applyPlayerAction(player);
                    sender.sendMessage(message(name, sender));
                }
                case "ban", "kick", "mute", "warn" -> {
                    if (args.length == 0) {
                        sender.sendMessage(ChatColor.RED + "Usage: /" + name + " <player> [reason]");
                        return true;
                    }
                    Player target = getServer().getPlayerExact(args[0]);
                    if (target == null) {
                        sender.sendMessage(ChatColor.RED + "Player not online: " + args[0]);
                        return true;
                    }
                    String reason = args.length > 1
                            ? String.join(" ", java.util.Arrays.copyOfRange(args, 1, args.length))
                            : "No reason given";
                    if (name.equals("kick")) {
                        target.kickPlayer(reason);
                    } else {
                        target.sendMessage(ChatColor.RED + "You were " + name + "ed: " + reason);
                    }
                    sender.sendMessage(message(name, sender).replace("{target}", target.getName()));
                }
                default -> sender.sendMessage(message(name, sender));
            }
            return true;
        }

        private void applyPlayerAction(Player player) {
            switch (name) {
                case "heal" -> player.setHealth(20.0);
                case "feed" -> player.setFoodLevel(20);
                case "fly" -> {
                    boolean next = !player.getAllowFlight();
                    player.setAllowFlight(next);
                    player.setFlying(next);
                }
                case "god" -> player.setInvulnerable(!player.isInvulnerable());
                case "clear" -> player.getInventory().clear();
                case "spawn" -> player.teleport(player.getWorld().getSpawnLocation());
                case "kit" -> {
                    player.getInventory().addItem(new ItemStack(Material.BREAD, 8));
                    player.getInventory().addItem(new ItemStack(Material.TORCH, 16));
                }
                default -> { /* message-only command */ }
            }
        }
    }
}
`;

  return [
    { path: 'pom.xml', content: pom },
    { path: 'src/main/resources/plugin.yml', content: pluginYml },
    { path: 'src/main/resources/config.yml', content: configYml },
    { path: 'src/main/java/com/its2pawan/' + pkg + '/Main.java', content: mainJava },
    {
      path: 'README.md',
      content: readme({
        name, prompt, commands,
        runLines: [
          'Requires Java 17+ and Maven. Build the jar:',
          '',
          '```bash',
          'mvn package',
          '```',
          '',
          'Copy `target/' + slug + '-1.0.0.jar` into your Paper 1.21 server `plugins/` folder and restart.',
          'Messages are editable in `plugins/' + pluginName + '/config.yml`.',
        ],
        structureLines: [
          '- `pom.xml` — Maven build (Paper API 1.21, Java 17)',
          '- `src/main/java/com/its2pawan/' + pkg + '/Main.java` — plugin entry point + command executors',
          '- `src/main/resources/plugin.yml` — commands & permissions',
          '- `src/main/resources/config.yml` — editable messages',
        ],
      }),
    },
  ];
}

// ============================================================
// 2. Discord bot — JavaScript (discord.js v14, slash + prefix)
// ============================================================
function discordJs({ name, prompt, commands }) {
  const slug = slugify(name);

  const pkgJson = JSON.stringify({
    name: slug,
    version: '1.0.0',
    description: truncate(cleanPrompt(prompt, name + ' Discord bot'), 200),
    main: 'src/index.js',
    scripts: { start: 'node src/index.js' },
    engines: { node: '>=18' },
    dependencies: { 'discord.js': '^14.16.3', dotenv: '^16.4.5' },
    author: 'Its2Pawan',
    license: 'MIT',
  }, null, 2) + '\n';

  const envExample = [
    '# Copy to .env and fill in (never commit .env)',
    'DISCORD_TOKEN=your-bot-token-here',
    'CLIENT_ID=your-application-id-here',
    'PREFIX=+',
    '',
  ].join('\n');

  const commandDefs = commands
    .map((c) => "  { name: '" + c + "', description: " + JSON.stringify(descFor(c)) + ' },')
    .join('\n');

  const indexJs = `'use strict';
/**
 * ${name} — Discord bot (discord.js v14) generated with Its2Pawan AI Builder.
 * Hybrid commands: every command works as a slash command AND with the
 * "+" prefix (change PREFIX in .env). Help uses a Components V2 panel.
 */
require('dotenv').config();
const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder,
  SeparatorSpacingSize, MessageFlags,
} = require('discord.js');

const PREFIX = process.env.PREFIX || '+';

const COMMANDS = [
${commandDefs}
];

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

function helpPanel() {
  const lines = COMMANDS.map(
    (c) => '\`/' + c.name + '\` · \`' + PREFIX + c.name + '\` — ' + c.description,
  );
  return new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('## ${name.replace(/'/g, "\\'")} — Help'),
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join('\\n')),
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('-# ${name.replace(/'/g, "\\'")} · by Its2Pawan'),
    );
}

/** Shared reply logic for slash + prefix. Returns a reply payload. */
function runCommand(name, ctx) {
  switch (name) {
    case 'help':
      return { components: [helpPanel()], flags: MessageFlags.IsComponentsV2 };
    case 'ping':
      return { content: 'Pong! Latency: ' + Math.round(client.ws.ping) + 'ms' };
    case 'info':
      return { content: '**${name.replace(/'/g, "\\'")}** — ' + COMMANDS.length + ' commands. Try \`' + PREFIX + 'help\`.' };
    case 'profile':
      return { content: ctx.user.tag + ' · ID: ' + ctx.user.id };
    case 'ban':
    case 'kick':
    case 'mute':
    case 'warn':
      if (!ctx.mentionedUser) {
        return { content: 'Usage: \`' + PREFIX + name + ' @user [reason]\`' };
      }
      return { content: ctx.mentionedUser.tag + ' would be ' + name + 'ed. Wire up the permission check + action here.' };
    case 'play':
    case 'skip':
    case 'queue':
    case 'music':
      return { content: 'Music is not wired up yet — connect a Lavalink node to enable \`' + name + '\`.' };
    default: {
      const cmd = COMMANDS.find((c) => c.name === name);
      return { content: (cmd ? cmd.description : name) + ' — done, ' + ctx.user.username + '!' };
    }
  }
}

async function registerSlashCommands() {
  const body = COMMANDS.map((c) =>
    new SlashCommandBuilder().setName(c.name).setDescription(c.description).toJSON(),
  );
  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body });
  console.log('Registered ' + body.length + ' slash commands.');
}

client.once('ready', async () => {
  console.log('Logged in as ' + client.user.tag);
  try {
    await registerSlashCommands();
  } catch (err) {
    console.error('Slash registration failed (check CLIENT_ID):', err.message);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  const payload = runCommand(interaction.commandName, {
    user: interaction.user,
    mentionedUser: null,
  });
  await interaction.reply(payload);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.content.startsWith(PREFIX)) return;
  const [rawName] = message.content.slice(PREFIX.length).trim().split(/\\s+/);
  const name = (rawName || '').toLowerCase();
  if (!COMMANDS.some((c) => c.name === name)) return;
  const payload = runCommand(name, {
    user: message.author,
    mentionedUser: message.mentions.users.first() || null,
  });
  await message.reply(payload);
});

if (!process.env.DISCORD_TOKEN) {
  console.error('Missing DISCORD_TOKEN — copy .env.example to .env and fill it in.');
  process.exit(1);
}
client.login(process.env.DISCORD_TOKEN);
`;

  return [
    { path: 'package.json', content: pkgJson },
    { path: '.env.example', content: envExample },
    { path: 'src/index.js', content: indexJs },
    {
      path: 'README.md',
      content: readme({
        name, prompt, commands,
        runLines: [
          'Requires Node.js 18+.',
          '',
          '```bash',
          'npm install',
          'cp .env.example .env   # fill DISCORD_TOKEN + CLIENT_ID',
          'npm start',
          '```',
          '',
          'Enable the **Message Content** intent in the Discord Developer Portal',
          '(Bot → Privileged Gateway Intents) so `+` prefix commands work.',
          'Slash commands register automatically on startup.',
        ],
        structureLines: [
          '- `src/index.js` — client, slash + prefix hybrid commands, Components V2 help panel',
          '- `.env.example` — token / client id / prefix template',
          '- `package.json` — discord.js ^14',
        ],
      }),
    },
  ];
}

// ============================================================
// 3. Discord bot — Python (discord.py, hybrid commands)
// ============================================================
function discordPy({ name, prompt, commands }) {
  const slug = slugify(name);

  const requirements = 'discord.py>=2.3\npython-dotenv>=1.0\n';
  const envExample = [
    '# Copy to .env and fill in (never commit .env)',
    'DISCORD_TOKEN=your-bot-token-here',
    '',
  ].join('\n');

  const pyCommands = commands.map((c) => {
    const fn = 'cmd_' + c.replace(/-/g, '_');
    let body;
    if (c === 'ping') {
      body = '    await ctx.reply(f"Pong! Latency: {round(bot.latency * 1000)}ms")';
    } else if (c === 'help') {
      const listing = commands.map((x) => '`+' + x + '` — ' + descFor(x)).join('\\n');
      body = '    await ctx.reply("**' + name.replace(/"/g, '\\"') + ' — Help**\\n' + listing + '")';
    } else if (['ban', 'kick', 'mute', 'warn'].includes(c)) {
      body = [
        '    if member is None:',
        '        await ctx.reply("Usage: `+' + c + ' @user [reason]`")',
        '        return',
        '    await ctx.reply(f"{member} would be ' + c + 'ed. Wire up the permission check + action here.")',
      ].join('\n');
      return [
        '@bot.hybrid_command(name="' + c + '", description=' + JSON.stringify(descFor(c)) + ')',
        'async def ' + fn + '(ctx: commands.Context, member: discord.Member = None, *, reason: str = "No reason given"):',
        body,
        '',
      ].join('\n');
    } else if (['play', 'skip', 'queue', 'music'].includes(c)) {
      body = '    await ctx.reply("Music is not wired up yet — connect a Lavalink node to enable `+' + c + '`.")';
    } else if (c === 'profile') {
      body = '    await ctx.reply(f"{ctx.author} · ID: {ctx.author.id}")';
    } else {
      body = '    await ctx.reply(' + JSON.stringify(descFor(c) + ' — done!') + ')';
    }
    return [
      '@bot.hybrid_command(name="' + c + '", description=' + JSON.stringify(descFor(c)) + ')',
      'async def ' + fn + '(ctx: commands.Context):',
      body,
      '',
    ].join('\n');
  }).join('\n');

  const botPy = `"""${name} — Discord bot (discord.py) generated with Its2Pawan AI Builder.

Hybrid commands: every command works as a slash command AND with the
"+" prefix. Slash commands sync automatically on startup.
"""
import os

import discord
from discord.ext import commands

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

intents = discord.Intents.default()
intents.message_content = True

bot = commands.Bot(command_prefix="+", intents=intents, help_command=None)


@bot.event
async def on_ready():
    print(f"Logged in as {bot.user} ({bot.user.id})")


async def setup_hook():
    synced = await bot.tree.sync()
    print(f"Synced {len(synced)} slash commands.")


bot.setup_hook = setup_hook

${pyCommands}
if __name__ == "__main__":
    token = os.getenv("DISCORD_TOKEN")
    if not token:
        raise SystemExit("Missing DISCORD_TOKEN — copy .env.example to .env and fill it in.")
    bot.run(token)
`;

  return [
    { path: 'requirements.txt', content: requirements },
    { path: '.env.example', content: envExample },
    { path: 'bot.py', content: botPy },
    {
      path: 'README.md',
      content: readme({
        name, prompt, commands,
        runLines: [
          'Requires Python 3.10+.',
          '',
          '```bash',
          'pip install -r requirements.txt',
          'cp .env.example .env   # fill DISCORD_TOKEN',
          'python bot.py',
          '```',
          '',
          'Enable the **Message Content** intent in the Discord Developer Portal',
          '(Bot → Privileged Gateway Intents) so `+` prefix commands work.',
        ],
        structureLines: [
          '- `bot.py` — bot, hybrid slash + prefix commands (' + slug + ')',
          '- `requirements.txt` — discord.py>=2.3, python-dotenv',
          '- `.env.example` — token template',
        ],
      }),
    },
  ];
}

// ============================================================
// 4. Web app (dark monochrome, responsive)
// ============================================================
function featureCards({ name, prompt, commands }) {
  const cards = commands
    .filter((c) => !['help', 'ping'].includes(c))
    .slice(0, 6)
    .map((c) => ({ title: c.charAt(0).toUpperCase() + c.slice(1), text: descFor(c) + ' — built into ' + name + '.' }));
  const sentences = cleanPrompt(prompt, '')
    .split(/[.!?\n]/).map((s) => s.trim()).filter((s) => s.length > 12);
  for (const s of sentences) {
    if (cards.length >= 6) break;
    cards.push({ title: truncate(s.split(/\s+/).slice(0, 4).join(' '), 40), text: truncate(s, 140) });
  }
  const defaults = [
    { title: 'Fast by default', text: 'No framework, no build step — plain HTML, CSS and JavaScript that loads instantly.' },
    { title: 'Responsive', text: 'Mobile-first fluid layout with 44px touch targets and zero horizontal scroll.' },
    { title: 'Easy to customize', text: 'Edit the text in index.html, the colours in style.css, the behaviour in script.js.' },
  ];
  for (const d of defaults) {
    if (cards.length >= 3) break;
    cards.push(d);
  }
  return cards.slice(0, 6);
}

function webApp({ name, prompt, commands }) {
  const cards = featureCards({ name, prompt, commands });
  const tagline = truncate(cleanPrompt(prompt, name + ' — built fast, styled dark.'), 160);

  const indexHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(name)}</title>
  <meta name="description" content="${escHtml(tagline)}">
  <meta name="author" content="Its2Pawan">
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <header class="site-header">
    <a class="logo" href="#">${escHtml(name)}</a>
    <button class="nav-toggle" id="navToggle" aria-label="Toggle navigation" aria-expanded="false">Menu</button>
    <nav class="site-nav" id="siteNav">
      <a href="#features">Features</a>
      <a href="#about">About</a>
      <a href="#start">Get started</a>
    </nav>
  </header>

  <main>
    <section class="hero">
      <p class="eyebrow">// ${escHtml(slugify(name))}</p>
      <h1>${escHtml(name)}</h1>
      <p class="tagline">${escHtml(tagline)}</p>
      <div class="hero-actions">
        <a class="btn btn-primary" href="#features">Explore features</a>
        <a class="btn btn-ghost" href="#start">Get started</a>
      </div>
    </section>

    <section id="features" class="section">
      <h2>Features</h2>
      <label class="search">
        <span class="search-label">Filter features</span>
        <input type="search" id="featureSearch" placeholder="Type to filter…" autocomplete="off">
      </label>
      <div class="grid" id="featureGrid">
${cards.map((c, i) => `        <article class="card" data-title="${escHtml(c.title.toLowerCase())}">
          <p class="card-index">${String(i + 1).padStart(2, '0')}</p>
          <h3>${escHtml(c.title)}</h3>
          <p>${escHtml(c.text)}</p>
        </article>`).join('\n')}
      </div>
      <p class="empty" id="featureEmpty" hidden>No features match your filter.</p>
    </section>

    <section id="about" class="section">
      <h2>About</h2>
      <p>${escHtml(tagline)}</p>
      <p>Commands and ideas from the original prompt: ${commands.map((c) => '<code>' + escHtml(c) + '</code>').join(' ')}</p>
    </section>

    <section id="start" class="section">
      <h2>Get started</h2>
      <p>Open <code>index.html</code> in a browser, or serve the folder:</p>
      <pre><code>npx serve .</code></pre>
      <button class="btn btn-primary" id="helloBtn" type="button">Say hello</button>
      <p class="toast" id="toast" role="status" aria-live="polite"></p>
    </section>
  </main>

  <footer class="site-footer">
    <p>© <span id="year"></span> ${escHtml(name)} · by Its2Pawan</p>
  </footer>

  <script src="script.js"></script>
</body>
</html>
`;

  const styleCss = `/* ${name} — dark monochrome theme */
:root {
  --bg: #050505;
  --surface: #0d0d0d;
  --text: #f5f5f5;
  --muted: #a3a3a3;
  --border: #262626;
  --accent: #ffffff;
  --on-accent: #050505;
  --radius: 14px;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
  line-height: 1.6;
}

code, pre, .eyebrow, .card-index {
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
}

.site-header {
  position: sticky;
  top: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.75rem clamp(1rem, 4vw, 3rem);
  background: rgba(5, 5, 5, 0.92);
  border-bottom: 1px solid var(--border);
}

.logo { color: var(--text); font-weight: 700; text-decoration: none; letter-spacing: 0.02em; }

.site-nav { display: flex; gap: 1.25rem; }
.site-nav a {
  color: var(--muted);
  text-decoration: none;
  min-height: 44px;
  display: inline-flex;
  align-items: center;
}
.site-nav a:hover { color: var(--text); }

.nav-toggle {
  display: none;
  min-height: 44px;
  padding: 0 1rem;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 10px;
  cursor: pointer;
}

main { max-width: 1080px; margin: 0 auto; padding: 0 clamp(1rem, 4vw, 3rem); }

.hero { padding: clamp(3rem, 10vw, 6rem) 0 3rem; border-bottom: 1px solid var(--border); }
.eyebrow { color: var(--muted); margin: 0 0 0.5rem; font-size: 0.85rem; }
.hero h1 { margin: 0; font-size: clamp(2.2rem, 6vw, 4rem); line-height: 1.1; }
.tagline { color: var(--muted); max-width: 42rem; font-size: 1.1rem; }

.hero-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.5rem; }
.btn {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 1.4rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  text-decoration: none;
  cursor: pointer;
  font: inherit;
}
.btn-primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); font-weight: 600; }
.btn-ghost { background: transparent; color: var(--text); }
.btn-ghost:hover { border-color: var(--muted); }

.section { padding: 3rem 0; border-bottom: 1px solid var(--border); }
.section h2 { margin-top: 0; font-size: 1.6rem; }
.section p { color: var(--muted); max-width: 46rem; }
.section code { color: var(--text); }

.search { display: block; margin-bottom: 1.25rem; }
.search-label { display: block; color: var(--muted); font-size: 0.85rem; margin-bottom: 0.4rem; }
.search input {
  width: min(100%, 24rem);
  min-height: 44px;
  padding: 0 0.9rem;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 10px;
  font: inherit;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
  gap: 1rem;
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.25rem;
}
.card-index { color: var(--muted); margin: 0; font-size: 0.8rem; }
.card h3 { margin: 0.4rem 0; }
.card p { margin: 0; }

pre {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1rem;
  overflow-x: auto;
}
.toast { min-height: 1.6em; color: var(--text) !important; }
.empty { color: var(--muted); }

.site-footer {
  padding: 2rem clamp(1rem, 4vw, 3rem);
  color: var(--muted);
  font-size: 0.9rem;
}

@media (max-width: 640px) {
  .nav-toggle { display: inline-flex; align-items: center; }
  .site-nav {
    display: none;
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    flex-direction: column;
    gap: 0;
    padding: 0.5rem 1rem 1rem;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
  }
  .site-nav.open { display: flex; }
}
`;

  const scriptJs = `'use strict';
/* ${name} — interactions */
document.addEventListener('DOMContentLoaded', () => {
  const yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  const navToggle = document.getElementById('navToggle');
  const siteNav = document.getElementById('siteNav');
  if (navToggle && siteNav) {
    navToggle.addEventListener('click', () => {
      const open = siteNav.classList.toggle('open');
      navToggle.setAttribute('aria-expanded', String(open));
    });
  }

  const search = document.getElementById('featureSearch');
  const cards = Array.from(document.querySelectorAll('#featureGrid .card'));
  const empty = document.getElementById('featureEmpty');
  if (search) {
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      let visible = 0;
      for (const card of cards) {
        const match = !q || card.textContent.toLowerCase().includes(q);
        card.hidden = !match;
        if (match) visible += 1;
      }
      if (empty) empty.hidden = visible !== 0;
    });
  }

  const helloBtn = document.getElementById('helloBtn');
  const toast = document.getElementById('toast');
  let clicks = 0;
  if (helloBtn && toast) {
    helloBtn.addEventListener('click', () => {
      clicks += 1;
      toast.textContent = 'Hello from ${name.replace(/'/g, "\\'")}! (' + clicks + (clicks === 1 ? ' click' : ' clicks') + ')';
    });
  }
});
`;

  return [
    { path: 'index.html', content: indexHtml },
    { path: 'style.css', content: styleCss },
    { path: 'script.js', content: scriptJs },
    {
      path: 'README.md',
      content: readme({
        name, prompt, commands,
        runLines: [
          'No build step. Open `index.html` in a browser, or serve it:',
          '',
          '```bash',
          'npx serve .',
          '```',
        ],
        structureLines: [
          '- `index.html` — page structure & content',
          '- `style.css` — dark monochrome (#050505) responsive theme',
          '- `script.js` — nav toggle, feature filter, hello counter',
        ],
      }),
    },
  ];
}

// ============================================================
// 5. Chrome extension (Manifest V3)
// ============================================================
function chromeExtension({ name, prompt, commands }) {
  const description = truncate(cleanPrompt(prompt, name + ' Chrome extension'), 132);

  const manifest = JSON.stringify({
    manifest_version: 3,
    name,
    version: '1.0.0',
    description,
    author: 'Its2Pawan',
    action: { default_popup: 'popup.html', default_title: name },
    background: { service_worker: 'background.js' },
    permissions: ['storage'],
  }, null, 2) + '\n';

  const popupHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(name)}</title>
  <link rel="stylesheet" href="popup.css">
</head>
<body>
  <main class="popup">
    <h1>${escHtml(name)}</h1>
    <p class="desc">${escHtml(description)}</p>

    <section>
      <h2>Quick actions</h2>
      <ul class="actions">
${commands.map((c) => `        <li><button type="button" data-action="${escHtml(c)}">${escHtml(c)}</button><span>${escHtml(descFor(c))}</span></li>`).join('\n')}
      </ul>
    </section>

    <section>
      <h2>Note</h2>
      <label class="note-label" for="note">Saved note (chrome.storage)</label>
      <textarea id="note" rows="3" placeholder="Type a note…"></textarea>
      <button type="button" id="saveNote" class="primary">Save note</button>
      <p class="status" id="status" role="status" aria-live="polite"></p>
    </section>

    <footer>by Its2Pawan</footer>
  </main>
  <script src="popup.js"></script>
</body>
</html>
`;

  const popupCss = `/* ${name} popup — dark monochrome */
* { box-sizing: border-box; }
body {
  margin: 0;
  width: 320px;
  background: #050505;
  color: #f5f5f5;
  font-family: "Segoe UI", system-ui, sans-serif;
}
.popup { padding: 1rem; }
h1 { font-size: 1.15rem; margin: 0 0 0.25rem; }
h2 { font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.08em; color: #a3a3a3; }
.desc { color: #a3a3a3; margin: 0 0 1rem; font-size: 0.9rem; }
.actions { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.5rem; }
.actions li { display: flex; align-items: center; gap: 0.6rem; }
.actions span { color: #a3a3a3; font-size: 0.82rem; }
button {
  min-height: 44px;
  padding: 0 1rem;
  background: #0d0d0d;
  color: #f5f5f5;
  border: 1px solid #262626;
  border-radius: 10px;
  cursor: pointer;
  font: inherit;
}
button:hover { border-color: #a3a3a3; }
button.primary { background: #ffffff; color: #050505; border-color: #ffffff; font-weight: 600; width: 100%; }
.note-label { display: block; color: #a3a3a3; font-size: 0.82rem; margin-bottom: 0.35rem; }
textarea {
  width: 100%;
  margin-bottom: 0.6rem;
  padding: 0.6rem;
  background: #0d0d0d;
  color: #f5f5f5;
  border: 1px solid #262626;
  border-radius: 10px;
  font: inherit;
  resize: vertical;
}
.status { min-height: 1.4em; font-size: 0.85rem; color: #a3a3a3; }
footer { margin-top: 1rem; padding-top: 0.75rem; border-top: 1px solid #262626; color: #a3a3a3; font-size: 0.8rem; }
`;

  const popupJs = `'use strict';
/* ${name} popup logic */
const statusEl = document.getElementById('status');
const noteEl = document.getElementById('note');

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

async function storageGet(key) {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    const data = await chrome.storage.local.get(key);
    return data[key];
  }
  return localStorage.getItem(key);
}

async function storageSet(key, value) {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    await chrome.storage.local.set({ [key]: value });
    return;
  }
  localStorage.setItem(key, value);
}

document.addEventListener('DOMContentLoaded', async () => {
  const saved = await storageGet('note');
  if (saved && noteEl) noteEl.value = saved;

  document.getElementById('saveNote').addEventListener('click', async () => {
    await storageSet('note', noteEl.value);
    setStatus('Note saved.');
  });

  for (const btn of document.querySelectorAll('[data-action]')) {
    btn.addEventListener('click', async () => {
      const action = btn.getAttribute('data-action');
      if (action === 'ping' && typeof chrome !== 'undefined' && chrome.runtime) {
        const res = await chrome.runtime.sendMessage({ type: 'ping' });
        setStatus(res && res.type === 'pong' ? 'Background replied: pong' : 'No reply from background.');
        return;
      }
      setStatus(action + ' — wire up this action in popup.js.');
    });
  }
});
`;

  const backgroundJs = `'use strict';
/* ${name} background service worker (Manifest V3) */
chrome.runtime.onInstalled.addListener(() => {
  console.log('${name.replace(/'/g, "\\'")} installed.');
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'ping') {
    sendResponse({ type: 'pong', at: Date.now() });
    return true;
  }
  return false;
});
`;

  return [
    { path: 'manifest.json', content: manifest },
    { path: 'popup.html', content: popupHtml },
    { path: 'popup.css', content: popupCss },
    { path: 'popup.js', content: popupJs },
    { path: 'background.js', content: backgroundJs },
    {
      path: 'README.md',
      content: readme({
        name, prompt, commands,
        runLines: [
          '1. Open `chrome://extensions` in Chrome.',
          '2. Turn on **Developer mode** (top right).',
          '3. Click **Load unpacked** and select this folder.',
          '4. Pin the extension and click its icon to open the popup.',
        ],
        structureLines: [
          '- `manifest.json` — Manifest V3 declaration',
          '- `popup.html` / `popup.css` / `popup.js` — popup UI + note storage',
          '- `background.js` — service worker (ping/pong message handler)',
        ],
      }),
    },
  ];
}

// ============================================================
const TYPE_ALIASES = {
  'paper-plugin': 'paper-plugin', paper: 'paper-plugin', minecraft: 'paper-plugin',
  'discord-js': 'discord-js', discordjs: 'discord-js', 'discord.js': 'discord-js',
  'discord-py': 'discord-py', discordpy: 'discord-py', 'discord.py': 'discord-py',
  'web-app': 'web-app', web: 'web-app', website: 'web-app',
  'chrome-extension': 'chrome-extension', chrome: 'chrome-extension', extension: 'chrome-extension',
};

const BUILDERS = {
  'paper-plugin': paperPlugin,
  'discord-js': discordJs,
  'discord-py': discordPy,
  'web-app': webApp,
  'chrome-extension': chromeExtension,
};

function normalizeType(type) {
  const key = String(type == null ? '' : type).toLowerCase().trim();
  return TYPE_ALIASES[key] || null;
}

function generateProjectFiles({ type, name, prompt } = {}) {
  const normalized = normalizeType(type);
  if (!normalized) {
    throw new Error(
      'Unknown project type: ' + JSON.stringify(type) +
      '. Supported: ' + Object.keys(BUILDERS).join(', '),
    );
  }
  const projectName = String(name == null ? '' : name).trim() || 'My Project';
  const commands = detectCommands(prompt);
  return BUILDERS[normalized]({ name: projectName, prompt: prompt || '', commands });
}

module.exports = { generateProjectFiles, detectCommands, slugify, normalizeType, KNOWN_COMMANDS };
