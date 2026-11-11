'use strict';
/**
 * Текущее время для меток версий, не заданных вручную.
 *
 * Время запрашивается у серверов российского пула NTP; если ни один сервер не ответил
 * (нет сети, закрыт порт UDP 123), используется системное время компьютера.
 * Метка формируется по местному времени компьютера (часовой пояс системы).
 *
 * Это единственное сетевое обращение приложения: на сервер времени уходит стандартный
 * 48-байтовый запрос SNTP, данные книг в нём не передаются.
 * Переменная окружения ODC_NO_NTP=1 отключает запрос: время берётся из системных часов.
 */

const dgram = require('dgram');

const NTP_SERVERS = ['0.ru.pool.ntp.org', '1.ru.pool.ntp.org', '2.ru.pool.ntp.org', '3.ru.pool.ntp.org'];
const NTP_PORT = 123;
const NTP_TIMEOUT_MS = 2000;
/** Секунд между началом эпохи NTP (1900) и Unix (1970). */
const NTP_UNIX_OFFSET = 2208988800;
/** Ответ с датой раньше этой считается недостоверным. */
const MIN_PLAUSIBLE_MS = Date.UTC(2024, 0, 1);

/** Разбор ответа SNTP: возвращает Date или null, если ответ непригоден. */
function parseNtpResponse(msg) {
  if (!Buffer.isBuffer(msg) || msg.length < 48) return null;
  const leap = msg[0] >> 6;
  const mode = msg[0] & 0x07;
  const stratum = msg[1];
  if (mode !== 4 || leap === 3 || stratum < 1 || stratum > 15) return null; // не сервер либо часы сервера не синхронизированы
  let seconds = msg.readUInt32BE(40); // отметка времени передачи
  const fraction = msg.readUInt32BE(44);
  if (seconds === 0) return null;
  if (seconds < 0x80000000) seconds += 0x100000000; // эра NTP после 7 февраля 2036 года
  const ms = (seconds - NTP_UNIX_OFFSET) * 1000 + Math.round((fraction / 0x100000000) * 1000);
  if (!Number.isFinite(ms) || ms < MIN_PLAUSIBLE_MS) return null;
  return new Date(ms);
}

/** Запрос к одному серверу. Промис отклоняется при ошибке или по истечении времени ожидания. */
function queryServer(server, timeoutMs, closers) {
  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer = null;
    const close = () => {
      if (timer) clearTimeout(timer);
      try {
        socket.close();
      } catch (e) {
        /* сокет уже закрыт */
      }
    };
    const finish = (error, date) => {
      if (settled) return;
      settled = true;
      close();
      if (error) reject(error);
      else resolve({ date, server });
    };
    try {
      socket = dgram.createSocket('udp4');
    } catch (e) {
      reject(e);
      return;
    }
    closers.push(() => finish(new Error('отменено')));
    socket.unref();
    socket.on('error', (e) => finish(e));
    socket.on('message', (msg) => {
      const date = parseNtpResponse(msg);
      if (date) finish(null, date);
      else finish(new Error('непригодный ответ сервера времени'));
    });
    timer = setTimeout(() => finish(new Error('время ожидания истекло')), timeoutMs);
    const packet = Buffer.alloc(48);
    packet[0] = 0x23; // LI = 0, версия 4, режим 3 (клиент)
    socket.send(packet, 0, packet.length, NTP_PORT, server, (e) => {
      if (e) finish(e);
    });
  });
}

/** Первый пригодный ответ от любого из серверов либо null. */
async function queryNtp(servers, timeoutMs) {
  const closers = [];
  try {
    return await Promise.any(servers.map((server) => queryServer(server, timeoutMs, closers)));
  } catch (e) {
    return null;
  } finally {
    for (const close of closers) close();
  }
}

/**
 * Текущее время: сервер времени, при недоступности — системные часы.
 * @param {object} [opts] { servers, timeoutMs }
 * @returns {Promise<{date: Date, source: 'ntp'|'system', server: string}>}
 */
async function currentTime(opts = {}) {
  const disabled = /^(1|true|yes)$/i.test(process.env.ODC_NO_NTP || '');
  if (!disabled) {
    const ntp = await queryNtp(opts.servers || NTP_SERVERS, opts.timeoutMs || NTP_TIMEOUT_MS);
    if (ntp) return { date: ntp.date, source: 'ntp', server: ntp.server };
  }
  return { date: new Date(), source: 'system', server: '' };
}

/** Метка версии ГГГГММДДTЧЧмм по местному времени компьютера. */
function labelFromDate(date) {
  const p = (n, width = 2) => String(n).padStart(width, '0');
  return `${p(date.getFullYear(), 4)}${p(date.getMonth() + 1)}${p(date.getDate())}T${p(date.getHours())}${p(date.getMinutes())}`;
}

/** Название источника времени для отчёта и окна. */
function describeClockSource(clock) {
  if (!clock) return '';
  return clock.source === 'ntp' ? `сервер времени ${clock.server}` : 'системные часы компьютера';
}

module.exports = { NTP_SERVERS, currentTime, labelFromDate, describeClockSource, parseNtpResponse };
