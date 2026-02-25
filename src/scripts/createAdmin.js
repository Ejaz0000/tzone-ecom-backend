#!/usr/bin/env node
/**
 * Create Admin User Script
 * 
 * Usage:
 *   node src/scripts/createAdmin.js
 *   
 * Or with arguments:
 *   node src/scripts/createAdmin.js --email admin@example.com --name "Admin" --password secret123
 */

const bcrypt = require('bcryptjs');
const readline = require('readline');
const db = require('../config/database');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function question(prompt) {
  return new Promise((resolve) => {
    rl.question(prompt, resolve);
  });
}

function hiddenQuestion(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    
    let password = '';
    stdin.on('data', function handler(char) {
      char = char.toString();
      
      switch (char) {
        case '\n':
        case '\r':
        case '\u0004':
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', handler);
          console.log();
          resolve(password);
          break;
        case '\u0003':
          process.exit();
          break;
        case '\u007F':
          password = password.slice(0, -1);
          process.stdout.clearLine();
          process.stdout.cursorTo(0);
          process.stdout.write(prompt + '*'.repeat(password.length));
          break;
        default:
          password += char;
          process.stdout.write('*');
          break;
      }
    });
  });
}

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {};
  
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace('--', '');
    const value = args[i + 1];
    options[key] = value;
  }
  
  return options;
}

async function createAdmin() {
  console.log('\n🔐 Create Admin User\n');
  
  const args = parseArgs();
  
  let email = args.email;
  let name = args.name;
  let password = args.password;
  
  // Interactive mode if not all arguments provided
  if (!email) {
    email = await question('Email: ');
    email = email.trim();
  }
  
  if (!email) {
    console.error('❌ Email is required');
    process.exit(1);
  }
  
  if (!name) {
    name = await question('Name: ');
    name = name.trim();
  }
  
  if (!name) {
    console.error('❌ Name is required');
    process.exit(1);
  }
  
  if (!password) {
    password = await hiddenQuestion('Password: ');
    const confirmPassword = await hiddenQuestion('Confirm Password: ');
    
    if (password !== confirmPassword) {
      console.error('❌ Passwords do not match');
      process.exit(1);
    }
  }
  
  if (!password || password.length < 8) {
    console.error('❌ Password must be at least 8 characters');
    process.exit(1);
  }
  
  // Check if user exists
  const existing = db.prepare('SELECT * FROM accounts_user WHERE email = ?').get(email.toLowerCase());
  
  if (existing) {
    const update = await question(`User ${email} already exists. Update to admin? [y/N]: `);
    
    if (update.toLowerCase() === 'y') {
      const hashedPassword = bcrypt.hashSync(password, 12);
      db.prepare(`
        UPDATE accounts_user 
        SET is_staff = 1, is_active = 1, password = ?
        WHERE id = ?
      `).run(hashedPassword, existing.id);
      
      console.log(`\n✅ Updated user "${email}" to admin`);
    } else {
      console.log('Operation cancelled');
    }
    
    rl.close();
    process.exit(0);
  }
  
  // Create new admin user
  const hashedPassword = bcrypt.hashSync(password, 12);
  const now = new Date().toISOString();
  
  try {
    const result = db.prepare(`
      INSERT INTO accounts_user (email, name, phone, password, is_active, is_staff, is_superuser, date_joined, last_login)
      VALUES (?, ?, '', ?, 1, 1, 1, ?, ?)
    `).run(email.toLowerCase(), name, hashedPassword, now, now);
    
    console.log('\n✅ Admin user created successfully!\n');
    console.log('Admin Details:');
    console.log(`  ID: ${result.lastInsertRowid}`);
    console.log(`  Email: ${email.toLowerCase()}`);
    console.log(`  Name: ${name}`);
    console.log(`  Is Staff: true`);
    console.log(`  Is Superuser: true`);
    console.log('\nYou can now login to the admin dashboard with these credentials.\n');
  } catch (error) {
    console.error('❌ Error creating admin user:', error.message);
    process.exit(1);
  }
  
  rl.close();
}

createAdmin();
