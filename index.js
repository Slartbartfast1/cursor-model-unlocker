#!/usr/bin/env node

const Database = require('better-sqlite3');
const path = require('path');
const os = require('os');
const fs = require('fs');
const chalk = require('chalk');
const ora = require('ora');
const { program } = require('commander');
const { FULL_MODEL_LIST, FEATURE_MODEL_CONFIGS } = require('./models');

// Constants
const DB_PATH = path.join(
  os.homedir(),
  'Library/Application Support/Cursor/User/globalStorage/state.vscdb'
);
const CONFIG_KEY = 'src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser';
const BACKUP_DIR = path.join(os.homedir(), '.cursor-model-unlocker-backups');

/**
 * Check if Cursor is running
 */
function isCursorRunning() {
  try {
    const { execSync } = require('child_process');
    const result = execSync('pgrep -x "Cursor"', { encoding: 'utf-8' });
    return result.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Create backup of the database
 */
function createBackup() {
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(BACKUP_DIR, `state.vscdb.backup_${timestamp}`);

  fs.copyFileSync(DB_PATH, backupPath);

  // Keep only last 10 backups
  const backups = fs.readdirSync(BACKUP_DIR)
    .filter(f => f.startsWith('state.vscdb.backup_'))
    .sort()
    .reverse();

  for (const old of backups.slice(10)) {
    fs.unlinkSync(path.join(BACKUP_DIR, old));
  }

  return backupPath;
}

/**
 * Get latest backup
 */
function getLatestBackup() {
  if (!fs.existsSync(BACKUP_DIR)) {
    return null;
  }

  const backups = fs.readdirSync(BACKUP_DIR)
    .filter(f => f.startsWith('state.vscdb.backup_'))
    .sort()
    .reverse();

  return backups.length > 0 ? path.join(BACKUP_DIR, backups[0]) : null;
}

/**
 * Read current configuration from database
 */
function readConfig(db) {
  const stmt = db.prepare('SELECT value FROM ItemTable WHERE key = ?');
  const row = stmt.get(CONFIG_KEY);

  if (!row) {
    throw new Error('Configuration not found in database. Is Cursor installed?');
  }

  return JSON.parse(row.value);
}

/**
 * Write configuration to database
 */
function writeConfig(db, config) {
  const stmt = db.prepare('UPDATE ItemTable SET value = ? WHERE key = ?');
  stmt.run(JSON.stringify(config), CONFIG_KEY);
}

/**
 * List current models
 */
function listModels() {
  const spinner = ora('Reading Cursor configuration...').start();

  try {
    if (!fs.existsSync(DB_PATH)) {
      spinner.fail('Cursor database not found. Is Cursor installed?');
      process.exit(1);
    }

    const db = new Database(DB_PATH, { readonly: true });
    const config = readConfig(db);
    db.close();

    const models = config.availableDefaultModels2 || [];

    spinner.succeed(`Found ${models.length} models\n`);

    console.log(chalk.bold('Available Models:'));
    console.log(chalk.gray('─'.repeat(60)));

    for (const model of models) {
      const thinking = model.supportsThinking ? chalk.yellow('🧠') : '  ';
      const agent = model.supportsAgent ? chalk.blue('🤖') : '  ';
      console.log(`  ${thinking}${agent} ${chalk.green(model.clientDisplayName)} ${chalk.gray(`(${model.name})`)}`);
    }

    console.log(chalk.gray('─'.repeat(60)));
    console.log(chalk.yellow('🧠') + ' = Supports Thinking  ' + chalk.blue('🤖') + ' = Supports Agent');

  } catch (error) {
    spinner.fail(`Error: ${error.message}`);
    process.exit(1);
  }
}

/**
 * Unlock all models
 */
function unlockModels(options = {}) {
  let spinner = ora('Checking Cursor status...').start();

  try {
    // Check if Cursor is running
    if (isCursorRunning() && !options.force) {
      spinner.fail('Cursor is running. Please close Cursor first, or use --force flag.');
      process.exit(1);
    }

    // Check database exists
    if (!fs.existsSync(DB_PATH)) {
      spinner.fail('Cursor database not found. Is Cursor installed?');
      process.exit(1);
    }

    // Create backup
    spinner.text = 'Creating backup...';
    const backupPath = createBackup();
    spinner.succeed(`Backup created: ${chalk.gray(backupPath)}`);

    // Open database
    spinner = ora('Reading configuration...').start();
    const db = new Database(DB_PATH);
    const config = readConfig(db);

    const oldCount = (config.availableDefaultModels2 || []).length;

    // Update models
    spinner.text = 'Updating model list...';
    config.availableDefaultModels2 = FULL_MODEL_LIST;
    config.featureModelConfigs = FEATURE_MODEL_CONFIGS;

    // Write back
    spinner.text = 'Writing configuration...';
    writeConfig(db, config);
    db.close();

    // Clean WAL files
    const walPath = DB_PATH + '-wal';
    const shmPath = DB_PATH + '-shm';
    if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
    if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);

    spinner.succeed(`Models unlocked! ${chalk.gray(`(${oldCount} → ${FULL_MODEL_LIST.length} models)`)}`);

    console.log('\n' + chalk.green('✓') + ' Successfully unlocked all models!\n');
    console.log(chalk.bold('Added Models:'));
    console.log(chalk.gray('─'.repeat(50)));

    const categories = {
      'Claude': FULL_MODEL_LIST.filter(m => m.name.includes('claude')),
      'GPT': FULL_MODEL_LIST.filter(m => m.name.includes('gpt') || m.name.includes('o3')),
      'Gemini': FULL_MODEL_LIST.filter(m => m.name.includes('gemini')),
      'Others': FULL_MODEL_LIST.filter(m =>
        !m.name.includes('claude') &&
        !m.name.includes('gpt') &&
        !m.name.includes('o3') &&
        !m.name.includes('gemini')
      )
    };

    for (const [category, models] of Object.entries(categories)) {
      if (models.length > 0) {
        console.log(chalk.cyan(`\n  ${category}:`));
        for (const model of models) {
          console.log(`    - ${model.clientDisplayName}`);
        }
      }
    }

    console.log('\n' + chalk.yellow('⚠️  Note:'));
    console.log('   Models are now visible in Cursor, but server-side');
    console.log('   restrictions may still apply based on your account.');
    console.log('   Using a VPN may help bypass regional restrictions.\n');

  } catch (error) {
    spinner.fail(`Error: ${error.message}`);
    process.exit(1);
  }
}

/**
 * Restore from backup
 */
function restoreBackup() {
  const spinner = ora('Looking for backup...').start();

  try {
    const backupPath = getLatestBackup();

    if (!backupPath) {
      spinner.fail('No backup found.');
      process.exit(1);
    }

    if (isCursorRunning()) {
      spinner.fail('Cursor is running. Please close Cursor first.');
      process.exit(1);
    }

    spinner.text = 'Restoring backup...';
    fs.copyFileSync(backupPath, DB_PATH);

    // Clean WAL files
    const walPath = DB_PATH + '-wal';
    const shmPath = DB_PATH + '-shm';
    if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
    if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);

    spinner.succeed(`Restored from: ${chalk.gray(backupPath)}`);

  } catch (error) {
    spinner.fail(`Error: ${error.message}`);
    process.exit(1);
  }
}

/**
 * Import models from a JSON file
 */
function importModels(filePath) {
  const spinner = ora('Importing models...').start();

  try {
    if (!fs.existsSync(filePath)) {
      spinner.fail(`File not found: ${filePath}`);
      process.exit(1);
    }

    if (isCursorRunning()) {
      spinner.fail('Cursor is running. Please close Cursor first.');
      process.exit(1);
    }

    // Read import file
    const importData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));

    if (!importData.availableDefaultModels2) {
      spinner.fail('Invalid import file: missing availableDefaultModels2');
      process.exit(1);
    }

    // Create backup
    spinner.text = 'Creating backup...';
    createBackup();

    // Update database
    spinner.text = 'Updating configuration...';
    const db = new Database(DB_PATH);
    const config = readConfig(db);

    config.availableDefaultModels2 = importData.availableDefaultModels2;
    if (importData.featureModelConfigs) {
      config.featureModelConfigs = importData.featureModelConfigs;
    }

    writeConfig(db, config);
    db.close();

    // Clean WAL files
    const walPath = DB_PATH + '-wal';
    const shmPath = DB_PATH + '-shm';
    if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
    if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);

    spinner.succeed(`Imported ${importData.availableDefaultModels2.length} models from ${filePath}`);

  } catch (error) {
    spinner.fail(`Error: ${error.message}`);
    process.exit(1);
  }
}

/**
 * Export current models to a JSON file
 */
function exportModels(filePath) {
  const spinner = ora('Exporting models...').start();

  try {
    const db = new Database(DB_PATH, { readonly: true });
    const config = readConfig(db);
    db.close();

    const exportData = {
      availableDefaultModels2: config.availableDefaultModels2,
      featureModelConfigs: config.featureModelConfigs,
      exportedAt: new Date().toISOString()
    };

    fs.writeFileSync(filePath, JSON.stringify(exportData, null, 2));

    spinner.succeed(`Exported ${config.availableDefaultModels2?.length || 0} models to ${filePath}`);

  } catch (error) {
    spinner.fail(`Error: ${error.message}`);
    process.exit(1);
  }
}

// CLI setup
program
  .name('cursor-model-unlocker')
  .description('Unlock all AI models in Cursor editor on macOS')
  .version('1.0.0');

program
  .command('unlock')
  .description('Unlock all available AI models')
  .option('-f, --force', 'Force unlock even if Cursor is running')
  .action((options) => unlockModels(options));

program
  .command('list')
  .description('List currently available models')
  .action(listModels);

program
  .command('restore')
  .description('Restore from the latest backup')
  .action(restoreBackup);

program
  .command('backup')
  .description('Create a backup of the current configuration')
  .action(() => {
    const spinner = ora('Creating backup...').start();
    try {
      const backupPath = createBackup();
      spinner.succeed(`Backup created: ${chalk.gray(backupPath)}`);
    } catch (error) {
      spinner.fail(`Error: ${error.message}`);
      process.exit(1);
    }
  });

program
  .command('export <file>')
  .description('Export current models to a JSON file')
  .action(exportModels);

program
  .command('import <file>')
  .description('Import models from a JSON file')
  .action(importModels);

// Default action (no command specified)
program
  .action(() => {
    unlockModels();
  });

program.parse();
