import { Logger } from "@nestjs/common";
import * as fs from "fs";
import * as path from "path";

const logger = new Logger("OverseerBot");

interface ScheduleSlot {
  start: string;
  end: string;
  title: string;
}

interface ReminderItem {
  id: string;
  date: string; // YYYY-MM-DD (MSK)
  time: string; // HH:MM (MSK)
  title: string;
  notified: string[]; // ['morning', '60m', '15m', 'now']
  done?: boolean;
}

const DEFAULT_SCHEDULE: ScheduleSlot[] = [
  { start: "00:00", end: "09:30", title: "Сон и восстановление" },
  { start: "09:30", end: "11:00", title: "Утренний старт & Лиды" },
  { start: "11:00", end: "13:00", title: "Красный код: ООП/TS руками" },
  { start: "13:00", end: "14:00", title: "Обед и перерыв" },
  { start: "14:00", end: "19:00", title: "Уроки, ученики и подготовка" },
  { start: "19:00", end: "21:30", title: "Вечерний слот (Заказы / 3D)" },
  { start: "21:30", end: "23:59", title: "Вечерний шлюз (Отдых без проектов)" },
];

const CHECKIN_PROMPTS: Record<string, string> = {
  "09:30":
    "☀️ *09:30 — Утренний старт!*\n1) Какие дела и уроки на сегодня? Напиши в формате `сегодня 18:00 Урок`.\n2) Какое *одно* живое действие по лидам сделаешь до 11:00?",
  "12:00":
    "💧 *12:00 — Здоровье (обязательно!):*\nВстань из кресла на 3 минуты: сделай 15 приседаний, потяни спину вверх и выпей стакан воды.",
  "13:30":
    "💻 *13:30 — Проверка Красного кода!*\nСколько минут чистого кода ты написал руками в `oop-room-2` / `oop-ts-studio` без генерации ИИ?",
  "16:00":
    "🚶 *16:00 — Разгрузка глаз и шеи:*\nОтойди от экрана на 5–10 минут, посмотри в окно вдаль, разомни шею и плечи.",
  "18:30":
    "🎓 *18:30 — Итог дневных уроков.*\nКак прошли занятия? Фиксируем результат или есть силы на 1 шаг по заказам?",
  "20:00":
    "💪 *20:00 — Вечерний разгон крови:*\nСделай 15 отжиманий (или планку 40 сек) + стакан воды, чтобы снять застой в спине после кресла.",
  "21:30":
    "🌙 *21:30 — Вечерний шлюз!*\nЗакрывай IDE, слайсеры и новые проекты. Напиши итог дня и готовься ко сну до 00:00.",
};

const REPLY_MENU = {
  keyboard: [
    [{ text: "📊 Статус" }, { text: "📌 Мои дела" }],
    [{ text: "✅ Код 45м" }, { text: "✅ Клиент/Лид" }],
    [{ text: "💪 Разминка" }, { text: "🌙 Шлюз 21:30" }],
    [{ text: "🗓 Расписание" }, { text: "➕ Запланировать" }],
  ],
  resize_keyboard: true,
};

const INLINE_CHECKIN = {
  inline_keyboard: [
    [
      { text: "✅ Код 45м руками", callback_data: "done:code" },
      { text: "✅ Лид / клиент", callback_data: "done:lead" },
    ],
    [
      { text: "💪 Разминка", callback_data: "done:health" },
      { text: "🌙 Шлюз 21:30", callback_data: "done:gate" },
    ],
    [
      { text: "📌 Мои дела", callback_data: "reminders" },
      { text: "📊 Статус", callback_data: "status" },
    ],
  ],
};

const SYSTEM_PROMPT = `Ты — строгий, но поддерживающий персональный Надзиратель и психоаналитик-менеджер Вадима.
Его 6 главных дефектов:
1. Инструментальная прокрастинация (строит ботов/радары/сайты вместо живых продаж и откликов).
2. Разрыв «Экзоскелет vs Мышцы» (использует ИИ как костыль вместо ручного написания базового кода в oop-room-2 / oop-ts-studio).
3. Дофаминовое расщепление (прыгает между 3D-печатью, ESP32, играми, настройкой Linux и кодом).
4. Ночной дофаминовый сдвиг (сидит до 01:00, потом просыпается к 11:00).
5. Делегирование мелкой рутины.
6. Перфекционизм упаковки до валидации рынком.
Если Вадим в сообщении просит напомнить о деле/уроке/встрече или переносит занятие на конкретную дату и время — в САМОЙ ПЕРВОЙ строке ответа выведи ровно:
ADD_REMINDER|YYYY-MM-DD|HH:MM|Короткое название дела
А со следующей строки — короткий ответ Вадиму (3–5 предложений). Если он просто болтает или оправдывается — разбери без ADD_REMINDER.`;

export function startOverseerBot(): void {
  const token = (process.env.OVERSEER_BOT_TOKEN || "").trim();
  const adminId = (process.env.OVERSEER_ADMIN_ID || "657055853").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!token) {
    logger.log("OVERSEER_BOT_TOKEN не задан — 24/7 Надзиратель отключён.");
    return;
  }

  const dataFile = path.join(process.cwd(), "overseer_reminders.json");
  let schedule: ScheduleSlot[] = [...DEFAULT_SCHEDULE];
  let currentDate = "";
  let checklist = { code: false, lead: false, health: false, gate: false };
  let sentCheckins = new Set<string>();
  let messages: Array<{ time: string; role: string; text: string }> = [];
  let reminders: ReminderItem[] = [
    {
      id: "markov_2026_12_08",
      date: "2026-12-08",
      time: "18:00",
      title: "Пробное занятие: Марков Роман",
      notified: [],
      done: false,
    },
  ];

  const loadRemindersFromDisk = () => {
    try {
      if (fs.existsSync(dataFile)) {
        const raw = JSON.parse(fs.readFileSync(dataFile, "utf8"));
        if (Array.isArray(raw)) reminders = raw;
      }
    } catch {
      // ignore read errors
    }
  };

  const saveRemindersToDisk = () => {
    try {
      fs.writeFileSync(dataFile, JSON.stringify(reminders, null, 2), "utf8");
    } catch {
      // ignore write errors
    }
  };
  loadRemindersFromDisk();

  const getMsk = (offsetDays = 0) => {
    const now = new Date();
    return new Date(now.getTime() + 3 * 3600 * 1000 + offsetDays * 86400 * 1000);
  };

  const getDateStr = (offsetDays = 0) => getMsk(offsetDays).toISOString().slice(0, 10);
  const getHm = () => getMsk().toISOString().slice(11, 16);

  const resetIfNewDay = () => {
    const d = getDateStr(0);
    if (d !== currentDate) {
      currentDate = d;
      checklist = { code: false, lead: false, health: false, gate: false };
      sentCheckins = new Set<string>();
      messages = [];
    }
  };

  const currentSlot = () => {
    const msk = getMsk();
    const cur = msk.getUTCHours() * 60 + msk.getUTCMinutes();
    for (const s of schedule) {
      const [sh, sm] = s.start.split(":").map(Number);
      const [eh, em] = s.end.split(":").map(Number);
      if (sh * 60 + sm <= cur && cur <= eh * 60 + em) return s;
    }
    return { start: "00:00", end: "23:59", title: "Вне расписания" };
  };

  const tgCall = async (method: string, payload?: Record<string, unknown>) => {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: payload ? "POST" : "GET",
      headers: payload ? { "Content-Type": "application/json" } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
    });
    return res.json();
  };

  const sendTg = async (
    text: string,
    replyMarkup: Record<string, unknown> = REPLY_MENU,
  ) => {
    try {
      await tgCall("sendMessage", {
        chat_id: adminId,
        text,
        parse_mode: "Markdown",
        reply_markup: replyMarkup,
      });
    } catch {
      await tgCall("sendMessage", {
        chat_id: adminId,
        text,
        reply_markup: replyMarkup,
      }).catch(() => {});
    }
  };

  const addReminder = (date: string, time: string, title: string): ReminderItem => {
    const cleanTime = time.length === 4 ? `0${time}` : time;
    const item: ReminderItem = {
      id: `r_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      date,
      time: cleanTime,
      title: title.trim(),
      notified: [],
      done: false,
    };
    reminders.push(item);
    reminders.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    saveRemindersToDisk();
    return item;
  };

  const formatReminders = () => {
    const today = getDateStr(0);
    const active = reminders.filter((r) => !r.done && r.date >= today);
    if (!active.length) {
      return {
        text: "📌 *Запланированных дел пока нет.*\nНапиши, например: `завтра 18:00 Урок с Романом` или `10.12 15:30 Созвон`.",
        markup: INLINE_CHECKIN as Record<string, unknown>,
      };
    }
    const lines = active.map((r, i) => {
      const tag = r.date === today ? "Сегодня" : r.date === getDateStr(1) ? "Завтра" : r.date;
      return `${i + 1}. *${tag} ${r.time}* — ${r.title}`;
    });
    const buttons = active.slice(0, 6).map((r, i) => [
      { text: `✅ Готово #${i + 1}`, callback_data: `rdone:${r.id}` },
      { text: `🗑 Удалить #${i + 1}`, callback_data: `rdel:${r.id}` },
    ]);
    return {
      text: `📌 *Твои дела и уроки:*\n${lines.join("\n")}`,
      markup: { inline_keyboard: buttons } as Record<string, unknown>,
    };
  };

  const formatStatus = () => {
    const slot = currentSlot();
    const today = getDateStr(0);
    const todayItems = reminders.filter((r) => !r.done && r.date === today);
    const tasksText = todayItems.length
      ? "\n" + todayItems.map((r) => `  • *${r.time}* — ${r.title}`).join("\n")
      : " нет";
    return (
      `📊 *Статус (${getHm()} МСК)*\n` +
      `Слот: *${slot.title}* (\`${slot.start}–${slot.end}\`)\n` +
      `📌 Дела на сегодня:${tasksText}\n` +
      `• Код 45м руками: ${checklist.code ? "✅" : "⬜"}\n` +
      `• 1+ действие по клиентам: ${checklist.lead ? "✅" : "⬜"}\n` +
      `• Разминка / вода: ${checklist.health ? "✅" : "⬜"}\n` +
      `• Шлюз 21:30: ${checklist.gate ? "✅" : "⬜"}`
    );
  };

  const tryQuickReminderParse = (text: string): ReminderItem | null => {
    // 1) "08.12 18:00 Текст" / "08.12.2026 в 18:00 Текст"
    const mDate = text.match(/(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\s+(?:в\s+)?(\d{1,2})(?::(\d{2}))?\s*(утра|дня|вечера|ночи)?/i);
    if (mDate) {
      const dd = mDate[1].padStart(2, "0");
      const mm = mDate[2].padStart(2, "0");
      const yyyy = mDate[3] || getDateStr(0).slice(0, 4);
      let hh = Number(mDate[4]);
      const min = mDate[5] || "00";
      const tod = (mDate[6] || "").toLowerCase();
      if ((tod === "вечера" || tod === "дня") && hh < 12) hh += 12;
      const title = text.replace(mDate[0], "").replace(/^(напомни|запиши|поставь)\s+/i, "").trim() || "Дело";
      return addReminder(`${yyyy}-${mm}-${dd}`, `${String(hh).padStart(2, "0")}:${min}`, title);
    }

    // 2) Естественный формат: "(сегодня|завтра|послезавтра)? ... в 9:00 вечера / в 21:00 / 18:00"
    const mTime = text.match(/\b(?:в\s+)?(\d{1,2})(?::(\d{2}))\s*(утра|дня|вечера|ночи)?\b|\bв\s+(\d{1,2})\s*(утра|дня|вечера|ночи)?\b/i);
    if (mTime) {
      let hh = Number(mTime[1] ?? mTime[4]);
      const min = mTime[2] || "00";
      const tod = (mTime[3] || mTime[5] || "").toLowerCase();
      if ((tod === "вечера" || tod === "дня") && hh < 12) hh += 12;
      if (hh >= 0 && hh <= 23) {
        let offset = 0;
        if (/послезавтра/i.test(text)) offset = 2;
        else if (/завтра/i.test(text)) offset = 1;
        const cleanTitle = text
          .replace(mTime[0], "")
          .replace(/\b(сегодня|завтра|послезавтра|напомни|запиши|поставь|мне)\b/gi, "")
          .replace(/\s+/g, " ")
          .trim() || "Напоминание";
        return addReminder(getDateStr(offset), `${String(hh).padStart(2, "0")}:${min}`, cleanTitle);
      }
    }
    return null;
  };

  const askGemini = async (
    userText: string,
    audioBase64?: string,
    audioMime = "audio/ogg",
  ) => {
    if (!geminiKey) {
      return `📝 Записал. Сейчас слот: *${currentSlot().title}*. Для напоминаний пиши: \`завтра 18:00 Дело\`.`;
    }
    const recent = messages
      .slice(-8)
      .map((m) => `- [${m.time}] ${m.role}: ${m.text}`)
      .join("\n");
    const prompt = `${SYSTEM_PROMPT}\n\nСегодняшняя дата МСК: ${getDateStr(0)} (Завтра: ${getDateStr(1)})\nВремя МСК: ${getHm()}\nСлот: ${currentSlot().title}\nЧек-лист: ${JSON.stringify(checklist)}\nИстория:\n${recent}\n\nСообщение Вадима: ${userText}`;
    const reqParts: Array<Record<string, unknown>> = [{ text: prompt }];
    if (audioBase64) {
      reqParts.push({ inlineData: { mimeType: audioMime, data: audioBase64 } });
    }
    const models = audioBase64
      ? ["gemini-3.8-flash", "gemini-flash-latest", "gemini-2.5-pro", "gemini-pro-latest"]
      : ["gemini-3.8-flash", "gemini-flash-latest", "gemini-2.5-pro", "gemma-4-26b-a4b-it", "gemma-4-31b-it"];
    for (const model of models) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contents: [{ parts: reqParts }] }),
          },
        );
        if (!res.ok) continue;
        const data: any = await res.json();
        const parts: any[] = data?.candidates?.[0]?.content?.parts || [];
        const answer = parts.filter((p) => !p?.thought && p?.text).pop()?.text;
        if (answer) {
          const added: ReminderItem[] = [];
          const cleanLines: string[] = [];
          for (const rawLine of String(answer).split("\n")) {
            const stripped = rawLine.replace(/`/g, "").trim();
            const rm = stripped.match(/ADD_REMINDER\|(\d{4}-\d{2}-\d{2})\|(\d{1,2}:\d{2})\|(.+)/i);
            if (rm) {
              added.push(addReminder(rm[1], rm[2], rm[3]));
            } else {
              cleanLines.push(rawLine);
            }
          }
          let out = cleanLines.join("\n").trim();
          if (added.length) {
            const confirm = added.map((a) => `📌 *Записано в дела: ${a.date} ${a.time} — ${a.title}*`).join("\n");
            out = out ? `${confirm}\n\n${out}` : confirm;
          }
          return out || "📌 Добавил в твои дела и напомню заранее!";
        }
      } catch {
        // try next fallback model
      }
    }
    return `📝 Записал (ИИ сейчас перегружен). Держи фокус на слоте «${currentSlot().title}»!`;
  };

  const handleText = async (raw: string) => {
    resetIfNewDay();
    const text = raw.trim();
    const low = text.toLowerCase();

    if (low === "/start") {
      await sendTg(
        "👁 *Надзиратель 24/7 (Railway) активен!*\nИспользуй кнопки внизу или просто пиши дела в формате:\n`завтра 18:00 Урок Роман`\n`сегодня 20:00 Позвонить`\n`09.12 14:00 Спринт`",
      );
      return;
    }
    if (text === "📊 Статус" || low === "/status") {
      await sendTg(formatStatus(), INLINE_CHECKIN);
      return;
    }
    if (text === "📌 Мои дела" || low === "/tasks") {
      const f = formatReminders();
      await sendTg(f.text, f.markup);
      return;
    }
    if (text === "🗓 Расписание" || low === "/schedule") {
      const cur = currentSlot();
      const lines = schedule.map(
        (s) =>
          `${s.start === cur.start ? "👉 " : "• "}\`${s.start}–${s.end}\` ${s.title}`,
      );
      const f = formatReminders();
      await sendTg(`🗓 *Базовый ритм дня:*\n${lines.join("\n")}\n\n${f.text}`, f.markup);
      return;
    }
    if (text === "✅ Код 45м") {
      checklist.code = true;
      await sendTg("✅ Засчитано: *Код 45м руками*!");
      return;
    }
    if (text === "✅ Клиент/Лид") {
      checklist.lead = true;
      await sendTg("✅ Засчитано: *Лид / клиент*!");
      return;
    }
    if (text === "🌙 Шлюз 21:30") {
      checklist.gate = true;
      await sendTg("✅ Засчитано: *Шлюз 21:30*!");
      return;
    }
    if (text === "💪 Разминка") {
      checklist.health = true;
      await sendTg("💪 Засчитано: *Разминка / здоровье*! Спина скажет спасибо.");
      return;
    }
    if (text === "➕ Запланировать" || text === "➕ Добавить слот") {
      await sendTg(
        "Напиши задачу с датой и временем, и я напомню за 1 час, за 15 мин и в момент старта:\n• `сегодня 20:30 Позвонить`\n• `завтра 18:00 Пробное занятие`\n• `10.12 15:00 Врач`\n*(Можно и просто словами: «напомни завтра в 14:00 ...»)*",
      );
      return;
    }

    const quick = tryQuickReminderParse(text);
    if (quick) {
      await sendTg(
        `📌 Запланировано: *${quick.date} в ${quick.time}* — ${quick.title}\nНапомню утром, за 1 час, за 15 минут и ровно в ${quick.time}.`,
      );
      return;
    }

    const m = text.match(/^(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})\s+(.+)$/);
    if (m) {
      const start = m[1].length === 4 ? `0${m[1]}` : m[1];
      const end = m[2].length === 4 ? `0${m[2]}` : m[2];
      const title = m[3].trim();
      schedule.push({ start, end, title });
      schedule.sort((a, b) => a.start.localeCompare(b.start));
      await sendTg(`🗓 Добавлено в базовый ритм: \`${start}–${end}\` ${title}`);
      return;
    }

    const tStr = getHm();
    messages.push({ time: tStr, role: "Вадим", text });
    const reply = await askGemini(text);
    messages.push({ time: tStr, role: "Надзиратель", text: reply });
    await sendTg(reply, INLINE_CHECKIN);
  };

  setInterval(() => {
    resetIfNewDay();
    const today = getDateStr(0);
    const hm = getHm();
    const [curH, curM] = hm.split(":").map(Number);
    const curTotal = curH * 60 + curM;

    if (CHECKIN_PROMPTS[hm] && !sentCheckins.has(hm)) {
      sentCheckins.add(hm);
      void sendTg(CHECKIN_PROMPTS[hm], INLINE_CHECKIN);
    }

    // Утренняя сводка дел на сегодня в 09:45
    if (hm === "09:45" && !sentCheckins.has("morning_tasks")) {
      sentCheckins.add("morning_tasks");
      const todayItems = reminders.filter((r) => !r.done && r.date === today);
      if (todayItems.length) {
        const list = todayItems.map((r) => `• *${r.time}* — ${r.title}`).join("\n");
        void sendTg(`📋 *План твоих дел на сегодня (${today}):*\n${list}`);
      }
    }

    // Точные напоминания за 60 мин, 15 мин и в момент старта
    let changed = false;
    for (const r of reminders) {
      if (r.done || r.date !== today) continue;
      const [rh, rm] = r.time.split(":").map(Number);
      const rTotal = rh * 60 + rm;
      const diff = rTotal - curTotal;
      if (diff <= 60 && diff > 55 && !r.notified.includes("60m")) {
        r.notified.push("60m");
        changed = true;
        void sendTg(`⏰ *Через 1 час (${r.time}):* ${r.title}`);
      } else if (diff <= 15 && diff > 10 && !r.notified.includes("15m")) {
        r.notified.push("15m");
        changed = true;
        void sendTg(`🔔 *Через 15 минут (${r.time}):* ${r.title}`);
      } else if (diff <= 0 && diff >= -2 && !r.notified.includes("now")) {
        r.notified.push("now");
        changed = true;
        void sendTg(`🚀 *Сейчас (${r.time}):* ${r.title}`);
      }
    }
    if (changed) saveRemindersToDisk();
  }, 25_000);

  void (async () => {
    let offset = 0;
    logger.log("👁 24/7 Overseer Telegram Bot запущен внутри vox-auspex!");
    while (true) {
      try {
        const data: any = await tgCall(
          `getUpdates?timeout=20&offset=${offset}`,
        );
        if (data?.ok && Array.isArray(data.result)) {
          for (const upd of data.result) {
            offset = Math.max(offset, Number(upd.update_id || 0) + 1);
            if (upd.callback_query) {
              const cq = upd.callback_query;
              if (String(cq.from?.id || "") !== adminId) continue;
              await tgCall("answerCallbackQuery", {
                callback_query_id: cq.id,
              }).catch(() => {});
              const d = String(cq.data || "");
              if (d.startsWith("done:")) {
                const k = d.split(":")[1] as "code" | "lead" | "health" | "gate";
                if (k in checklist) checklist[k] = true;
                await sendTg(
                  `✅ Засчитано!\n\n${formatStatus()}`,
                  INLINE_CHECKIN,
                );
              } else if (d === "status") {
                await sendTg(formatStatus(), INLINE_CHECKIN);
              } else if (d === "reminders") {
                const f = formatReminders();
                await sendTg(f.text, f.markup);
              } else if (d.startsWith("rdone:")) {
                const rid = d.split(":")[1];
                const item = reminders.find((x) => x.id === rid);
                if (item) {
                  item.done = true;
                  saveRemindersToDisk();
                }
                const f = formatReminders();
                await sendTg(`✅ Выполнено!\n\n${f.text}`, f.markup);
              } else if (d.startsWith("rdel:")) {
                const rid = d.split(":")[1];
                reminders = reminders.filter((x) => x.id !== rid);
                saveRemindersToDisk();
                const f = formatReminders();
                await sendTg(`🗑 Удалено.\n\n${f.text}`, f.markup);
              }
              continue;
            }
            const msg = upd.message;
            if (!msg || String(msg.chat?.id || "") !== adminId) continue;
            if (msg.voice?.file_id) {
              try {
                const fileMeta: any = await tgCall(`getFile?file_id=${msg.voice.file_id}`);
                const fPath = fileMeta?.result?.file_path;
                if (fPath) {
                  const audioRes = await fetch(`https://api.telegram.org/file/bot${token}/${fPath}`);
                  const b64 = Buffer.from(await audioRes.arrayBuffer()).toString("base64");
                  const tStr = getHm();
                  messages.push({ time: tStr, role: "Вадим", text: "[Голосовое сообщение]" });
                  const reply = await askGemini(
                    "Прослушай голосовое сообщение Вадима. Если он просит что-то запланировать/напомнить или перенести — добавь в первой строке ADD_REMINDER|YYYY-MM-DD|HH:MM|Название, а затем ответь ему.",
                    b64,
                    "audio/ogg",
                  );
                  messages.push({ time: tStr, role: "Надзиратель", text: reply });
                  await sendTg(reply, INLINE_CHECKIN);
                }
              } catch {
                await sendTg("🎙 Не удалось разобрать голосовое — попробуй ещё раз или напиши текстом.");
              }
              continue;
            }
            const txt = String(msg.text || "").trim();
            if (txt) await handleText(txt);
          }
        }
      } catch {
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();
}
