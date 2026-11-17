// Liste les retours suspects des derniers jours (lecture seule : rien n'est écrit en base).
//
//   node scripts/retours-suspects.js              → 90 derniers jours
//   node scripts/retours-suspects.js --jours 30   → 30 derniers jours
//
// La base est celle de app.js, ou MONGODB_URI si elle est définie.
//
// Produit deux fichiers CSV (séparateur ";", ouvrables dans Excel) dans le dossier parent du projet :
//  - retours_doublons_<N>j.csv : retours de même montant et même type, chez le même agrégateur,
//    arrivés à moins de 3 minutes d'intervalle (un des deux est peut-être faux).
//  - retours_mal_attribues_<N>j.csv : retours attribués à un agent alors que le numéro du SMS est vide
//    ou n'est pas le numéro de cet agent (signature du bug corrigé dans 86b1cb6).
//
// Pour chaque retour : espèces déjà remises dessus, montant utilisé pour solder des commandes,
// et SMS opérateur d'origine retrouvé par sa référence de transaction.

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const Order = require("../models/Order");
const User = require("../models/User");
const Cash = require("../models/Cash");
const Sms = require("../models/Sms");

const WINDOW_MS = 3 * 60 * 1000;
// Un agent peut changer de numéro : on accepte un numéro vers lequel l'agrégateur a envoyé à cet agent
// dans les 60 jours autour du retour (c'était alors son numéro).
const HISTORY_MS = 60 * 24 * 60 * 60 * 1000;
const PHONE_FIELDS = { am: "amPhone", mm: "mmPhone", flash: "flashPhone", express: "expressPhone" };

const daysArg = process.argv.indexOf("--jours");
const DAYS = daysArg > -1 ? parseInt(process.argv[daysArg + 1]) || 90 : 90;

const mongoUri = () => {
    if (process.env.MONGODB_URI) return process.env.MONGODB_URI;
    const app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
    const match = app.match(/mongoose\.connect\(\s*"([^"]+)"/);
    if (!match) throw new Error("URI MongoDB introuvable dans app.js : définissez MONGODB_URI");
    return match[1];
};

const formatDate = (d) => d ? new Date(d).toLocaleString("fr-FR", { timeZone: "Africa/Libreville" }) : "";

const csvCell = (value) => {
    const text = value === undefined || value === null ? "" : String(value).replace(/\s+/g, " ").trim();
    return /[";]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const writeCsv = (file, header, rows) => {
    const lines = [header, ...rows].map(row => row.map(csvCell).join(";"));
    fs.writeFileSync(file, "﻿" + lines.join("\r\n"), "utf8");
};

// Montant du retour déjà utilisé pour solder des commandes (recouvrement automatique).
// Les espèces remises ensuite sur le reste font baisser "rest" : on les retire pour ne pas les compter deux fois.
const usedForRecovery = (order, cash = 0) => order.read === true && order.message && order.message.startsWith("Utilisé")
    ? Math.max(0, parseInt(order.amount) - (parseInt(order.rest) || 0) - cash)
    : 0;

(async () => {

    await mongoose.connect(mongoUri());

    const since = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);
    const returns = await Order.find({ status: "return", date: { $gte: since } }).sort({ date: 1 }).lean();

    const userIds = [...new Set(returns.flatMap(o => [o.agent_id, o.agg_id]).filter(Boolean))];
    const users = await User.find({ _id: { $in: userIds } }).lean();
    const userById = new Map(users.map(u => [u._id.toString(), u]));

    const cashes = await Cash.find({ order_id: { $in: returns.map(o => o._id.toString()) } }).lean();
    const cashByOrder = new Map();
    for (const c of cashes) cashByOrder.set(c.order_id, (cashByOrder.get(c.order_id) || 0) + (parseInt(c.amount) || 0));

    const transIds = returns.map(o => o.trans_id).filter(Boolean);
    const smsList = await Sms.find({ "actions.payload.trans_id": { $in: transIds } }).lean();
    const smsByTrans = new Map();
    for (const s of smsList) {
        for (const a of s.actions || []) {
            if (a.name === "managereturns" && a.payload && a.payload.trans_id) smsByTrans.set(a.payload.trans_id, s);
        }
    }

    // Envois (commandes hors retours) par agent et par numéro, pour connaître les anciens numéros des agents.
    const returnPhones = [...new Set(returns.map(o => o.phone).filter(Boolean))];
    const sends = await Order.find(
        { phone: { $in: returnPhones }, status: { $ne: "return" }, agent_id: { $ne: null } },
        { agent_id: 1, phone: 1, date: 1 }
    ).lean();
    const sendDates = new Map();
    for (const s of sends) {
        const key = `${s.agent_id}|${s.phone}`;
        if (!sendDates.has(key)) sendDates.set(key, []);
        sendDates.get(key).push(new Date(s.date).getTime());
    }
    const usedNumberAtTheTime = (order) => (sendDates.get(`${order.agent_id}|${order.phone}`) || [])
        .some(t => Math.abs(t - new Date(order.date).getTime()) <= HISTORY_MS);

    // Numéro du SMS différent du numéro de l'agent à qui le retour est attribué,
    // et que l'agent n'utilisait pas non plus à cette période.
    const misattribution = (order) => {
        if (!order.agent_id) return "";
        const agent = userById.get(order.agent_id);
        if (!agent) return "agent introuvable";
        if (!order.phone) return "numéro vide dans le SMS";
        const expected = agent[PHONE_FIELDS[order.type]];
        if (expected && expected !== order.phone && !usedNumberAtTheTime(order)) return `numéro du SMS ${order.phone} ≠ numéro de l'agent ${expected}`;
        return "";
    };

    const describe = (order) => {
        const agent = order.agent_id ? userById.get(order.agent_id) : null;
        const agg = order.agg_id ? userById.get(order.agg_id) : null;
        const sms = order.trans_id ? smsByTrans.get(order.trans_id) : null;
        const cash = cashByOrder.get(order._id.toString()) || 0;
        const recovery = usedForRecovery(order, cash);
        return [
            formatDate(order.date),
            agg ? agg.name : order.agg_id,
            order.type,
            order.amount,
            agent ? agent.name : (order.agent_id ? "agent introuvable" : "non attribué"),
            agent ? agent.phone : "",
            order.phone,
            order.trans_id,
            order.read ? "oui" : "non",
            order.rest,
            cash,
            recovery,
            cash + recovery,
            misattribution(order),
            sms ? "oui" : "non",
            sms ? formatDate(sms.receivedAt) : "",
            sms ? sms.body : "",
            order.message,
            order._id.toString()
        ];
    };

    const columns = [
        "Date", "Agrégateur", "Type", "Montant", "Agent attribué", "Téléphone de l'agent", "Numéro lu dans le SMS",
        "Référence", "Lu", "Reste", "Espèces remises", "Utilisé en recouvrement", "Argent engagé",
        "Anomalie d'attribution", "SMS retrouvé", "SMS reçu le", "Texte du SMS", "Message", "Id"
    ];

    // Groupes de retours proches : même agrégateur, même type, même montant, à moins de 3 minutes.
    const byKey = new Map();
    for (const o of returns) {
        const key = `${o.agg_id}|${o.type}|${o.amount}`;
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(o);
    }

    const groups = [];
    for (const list of byKey.values()) {
        let current = [list[0]];
        for (let i = 1; i < list.length; i++) {
            if (new Date(list[i].date) - new Date(current[current.length - 1].date) <= WINDOW_MS) {
                current.push(list[i]);
            } else {
                if (current.length > 1) groups.push(current);
                current = [list[i]];
            }
        }
        if (current.length > 1) groups.push(current);
    }
    groups.sort((a, b) => new Date(b[0].date) - new Date(a[0].date));

    const verdict = (group) => {
        const phones = new Set(group.map(o => o.phone || ""));
        const agents = new Set(group.map(o => o.agent_id || ""));
        if (group.some(o => misattribution(o))) return "très suspect : attribution incohérente";
        if (phones.size > 1 || agents.size > 1) return "suspect : expéditeurs différents";
        return "à vérifier : même expéditeur (peut être deux vrais envois)";
    };

    const duplicateRows = [];
    groups.forEach((group, index) => {
        const v = verdict(group);
        const gap = Math.round((new Date(group[group.length - 1].date) - new Date(group[0].date)) / 1000);
        for (const o of group) duplicateRows.push([index + 1, v, gap, ...describe(o)]);
    });

    const misattributed = returns.filter(o => misattribution(o)).reverse();

    const dir = path.join(__dirname, "..", "..");
    const duplicatesFile = path.join(dir, `retours_doublons_${DAYS}j.csv`);
    const misattributedFile = path.join(dir, `retours_mal_attribues_${DAYS}j.csv`);

    writeCsv(duplicatesFile, ["Groupe", "Verdict", "Écart (s)", ...columns], duplicateRows);
    writeCsv(misattributedFile, columns, misattributed.map(describe));

    const engaged = (list) => list.reduce((sum, o) => {
        const cash = cashByOrder.get(o._id.toString()) || 0;
        return sum + cash + usedForRecovery(o, cash);
    }, 0);
    const count = (label) => groups.filter(g => verdict(g).startsWith(label)).length;

    console.log(`Retours analysés sur ${DAYS} jours : ${returns.length}`);
    console.log(`Groupes de retours proches : ${groups.length} (très suspects ${count("très")}, suspects ${count("suspect")}, à vérifier ${count("à vérifier")})`);
    console.log(`Retours mal attribués : ${misattributed.length}, argent engagé dessus : ${engaged(misattributed)} Fcfa`);
    console.log(`→ ${duplicatesFile}`);
    console.log(`→ ${misattributedFile}`);

    await mongoose.disconnect();
})().catch(async (err) => {
    console.error(err);
    await mongoose.disconnect();
    process.exit(1);
});
