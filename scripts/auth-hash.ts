/**
 * 生成 AgentPod 登录凭据（npm run auth:hash）。
 *
 *   npm run auth:hash                       # 随机生成强密码（只显示这一次），用户名默认 admin
 *   npm run auth:hash -- --user zhang       # 指定用户名
 *   printf '%s' '你的密码' | npm run auth:hash -- --stdin    # 从标准输入读取密码（不进 shell 历史）
 *
 * 只有明确带 --stdin 才会读标准输入；否则一律随机生成，避免在没有终端的环境里一直等输入。
 *
 * 输出两行环境变量，粘贴进 .env 即可。明文密码不会写进任何文件。
 */
import crypto from 'crypto';
import { hashPassword } from '../server/auth.ts';

const MIN_LEN = 10;
// 去掉易混淆字符（0/O、1/l/I），方便手抄
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function randomPassword(len = 24): string {
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  // 只去掉末尾换行，不动密码本身的空格
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

const args = process.argv.slice(2);
const userIdx = args.indexOf('--user');
const user = (userIdx >= 0 ? args[userIdx + 1] : '')?.trim() || 'admin';
if (/[\s'"]/.test(user)) {
  console.error('用户名不能包含空白或引号');
  process.exit(2);
}

let password: string;
let generated = false;
if (args.includes('--stdin')) {
  password = await readStdin();
  if (password.length < MIN_LEN) {
    console.error(`密码至少 ${MIN_LEN} 个字符（建议不加 --stdin，让工具生成随机强密码）`);
    process.exit(2);
  }
} else {
  password = randomPassword();
  generated = true;
}

console.log(`用户名：${user}`);
if (generated) console.log(`密码：${password}    ← 只显示这一次，请立刻存进密码管理器`);
console.log('\n把下面两行加入 .env（哈希用单引号包住，里面有 $ 符号）：\n');
console.log(`AGENTPOD_USER=${user}`);
console.log(`AGENTPOD_PASSWORD_HASH='${hashPassword(password)}'`);
console.log('\n改密码后旧登录会自动失效；要对外访问时，同时设置 AGENTPOD_HOST（例如 0.0.0.0）。');
