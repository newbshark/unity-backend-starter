import { Logger } from "@nestjs/common";

const logger = new Logger("OverseerBot");

const DEFAULT_SCHEDULE = [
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
    "☀️ *09:30 — Утренний старт!*\n1) Во сколько сегодня уроки? (напиши `16:00-17:30 Урок`)\n2) Какое *одно* живое действие по лидам сделаешь до 11:00?",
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
    [{ text: "📊 Статус" }, { text: "🗓 Расписание" }],
    [{ text: "✅ Код 45м" }, { text: "✅ Клиент/Лид" }],
    [{ text: "💪 Разминка" }, { text: "🌙 Шлюз 21:30" }],
    [{ text: "➕ Добавить слот" }],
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
    [{ text: "📊 Статус", callback_data: "status" }],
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
Отвечай коротко (3–6 предложений), по делу. Если Вадим оправдывается — покажи, какой дефект сработал, и дай ОДИН конкретный шаг на ближайшие 30–45 минут.`;

export function startOverseerBot(): void {
  const token = (process.env.OVERSEER_BOT_TOKEN || "").trim();
  const adminId = (process.env.OVERSEER_ADMIN_ID || "657055853").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!token) {
    logger.log("OVERSEER_BOT_TOKEN не задан — 24/7 Надзиратель отключён.");
    return;
  }

  let schedule = [...DEFAULT_SCHEDULE];
  let currentDate = "";
  let checklist = { code: false, lead: false, health: false, gate: false };
  let sentCheckins = new Set<string>();
  let messages: Array<{ time: string; role: string; text: string }> = [];

  const getMsk = () => {
    const now = new Date();
    return new Date(now.getTime() + 3 * 3600 * 1000);
  };

  const resetIfNewDay = () => {
    const d = getMsk().toISOString().slice(0, 10);
    if (d !== currentDate) {
      currentDate = d;
      checklist = { code: false, lead: false, health: false, gate: false };
      sentCheckins = new Set<string>();
      messages = [];
    }
  };

  const getHm = () => getMsk().toISOString().slice(11, 16);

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

  const formatStatus = () => {
    const slot = currentSlot();
    return (
      `📊 *Статус (${getHm()} МСК)*\n` +
      `Слот: *${slot.title}* (\`${slot.start}–${slot.end}\`)\n` +
      `• Код 45м руками: ${checklist.code ? "✅" : "⬜"}\n` +
      `• 1+ действие по клиентам: ${checklist.lead ? "✅" : "⬜"}\n` +
      `• Разминка / вода: ${checklist.health ? "✅" : "⬜"}\n` +
      `• Шлюз 21:30: ${checklist.gate ? "✅" : "⬜"}`
    );
  };

  const askGemini = async (userText: string) => {
    if (!geminiKey) {
      return `📝 Записал. Сейчас слот: *${currentSlot().title}*. Держи фокус на 1 конкретном шаге!`;
    }
    const recent = messages
      .slice(-8)
      .map((m) => `- [${m.time}] ${m.role}: ${m.text}`)
      .join("\n");
    const prompt = `${SYSTEM_PROMPT}\n\nВремя МСК: ${getHm()}\nСлот: ${currentSlot().title}\nЧек-лист: ${JSON.stringify(checklist)}\nИстория:\n${recent}\n\nСообщение Вадима: ${userText}`;
    for (const model of [
      "gemini-3.8-flash",
      "gemini-flash-latest",
      "gemma-4-26b-a4b-it",
      "gemma-4-31b-it",
    ]) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
          },
        );
        if (!res.ok) continue;
        const data: any = await res.json();
        const parts: any[] = data?.candidates?.[0]?.content?.parts || [];
        const answer = parts.filter((p) => !p?.thought && p?.text).pop()?.text;
        if (answer) return String(answer).trim();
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
        "👁 *Надзиратель 24/7 (Railway) активен!* Пользуйся кнопками внизу или пиши сюда любые мысли и оправдания.",
      );
      return;
    }
    if (text === "📊 Статус" || low === "/status") {
      await sendTg(formatStatus(), INLINE_CHECKIN);
      return;
    }
    if (text === "🗓 Расписание" || low === "/schedule") {
      const cur = currentSlot();
      const lines = schedule.map(
        (s) =>
          `${s.start === cur.start ? "👉 " : "• "}\`${s.start}–${s.end}\` ${s.title}`,
      );
      await sendTg(`🗓 *Расписание дня:*\n${lines.join("\n")}`);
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
    if (text === "➕ Добавить слот") {
      await sendTg("Напиши слот в формате:\n`16:00-17:30 Урок с Сашей`");
      return;
    }

    const m = text.match(/^(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})\s+(.+)$/);
    if (m) {
      const start = m[1].length === 4 ? `0${m[1]}` : m[1];
      const end = m[2].length === 4 ? `0${m[2]}` : m[2];
      const title = m[3].trim();
      schedule.push({ start, end, title });
      schedule.sort((a, b) => a.start.localeCompare(b.start));
      await sendTg(`🗓 Добавлено: \`${start}–${end}\` ${title}`);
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
    const hm = getHm();
    if (CHECKIN_PROMPTS[hm] && !sentCheckins.has(hm)) {
      sentCheckins.add(hm);
      void sendTg(CHECKIN_PROMPTS[hm], INLINE_CHECKIN);
    }
    const datedKey = `${currentDate}_${hm}`;
    const datedReminders: Record<string, string> = {
      "2026-12-08_10:00": "📌 *Напоминание на сегодня:* в *18:00* пробное занятие — *Марков Роман* (перенесено с 07.12).",
      "2026-12-08_17:00": "⏰ *Через 1 час (18:00):* пробное занятие — *Марков Роман*!",
      "2026-12-08_17:45": "🔔 *Через 15 минут (18:00):* пробное занятие — *Марков Роман*! Готовься к созвону.",
    };
    if (datedReminders[datedKey] && !sentCheckins.has(datedKey)) {
      sentCheckins.add(datedKey);
      void sendTg(datedReminders[datedKey], INLINE_CHECKIN);
    }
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
              }
              continue;
            }
            const msg = upd.message;
            if (!msg || String(msg.chat?.id || "") !== adminId) continue;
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
