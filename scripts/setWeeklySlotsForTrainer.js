// Set the Monday–Saturday class schedule and give every class to one trainer.
//
//   node scripts/setWeeklySlotsForTrainer.js            (preview only, changes nothing)
//   node scripts/setWeeklySlotsForTrainer.js --apply    (writes, in one transaction)
//
// Optional: --trainer="Hira"  (matched against first/last name; default "Hira")
//
// What it does, for each day Monday..Saturday:
//   1. Makes sure the day has a row in Times.
//   2. Soft-deletes the classes already on that day (Slot is paranoid:
//      deletedAt is set, past attendance/feedback keep working).
//   3. Creates the classes below, all assigned to the trainer, 50 minutes
//      each, in the canonical "hh:mm A" PKT format (helper/normalizeSlotTime).
//      Class type / intensity / description rotate per day and time.
// Sunday is not touched. Trial users' saved picks are not changed (the
// preview tells you how many point at classes that will be removed).

const db = require("../models");
const { Slot, Time, User, PreConsultationProfile, FreeTrailUsersSlots, sequelize } = db;
const { Op } = require("sequelize");
const moment = require("moment-timezone");

const APPLY = process.argv.includes("--apply");
const nameArg = (process.argv.find((a) => a.startsWith("--trainer=")) || "--trainer=Hira").split("=")[1].trim();

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const STARTS = ["08:00 AM", "10:00 AM", "11:00 AM", "02:00 PM", "04:00 PM", "07:30 PM", "09:00 PM", "10:00 PM"];
const CLASS_MINUTES = 50;

const ROUTINES = [
  { type: "Yoga", level: "Low", description: "Gentle flow to stretch, breathe and ease stress. Good for hormones and sleep." },
  { type: "HIIT", level: "High", description: "Short bursts of cardio with quick rests to burn fat and lift your energy." },
  { type: "Pilates", level: "Medium", description: "Core and posture work on the mat to tone your belly, back and hips." },
  { type: "Strength", level: "Medium", description: "Bodyweight and light-weight moves to build strength and boost metabolism." },
  { type: "Zumba", level: "Medium", description: "Fun dance cardio to music. Move, sweat and smile." },
  { type: "Low Impact", level: "Low", description: "Easy-on-the-joints cardio and toning. Great for beginners and PCOS." },
];
const routineFor = (d, i) => ROUTINES[(i + d) % ROUTINES.length];
const endOf = (start) => moment(start, "hh:mm A", true).add(CLASS_MINUTES, "minutes").format("hh:mm A");

function asJson(v, fallback) {
  if (v == null || v === "") return fallback;
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch (_) { return fallback; }
}

async function main() {
  const t = await sequelize.transaction();
  try {
    const like = `%${nameArg}%`;
    const trainers = await User.findAll({
      where: {
        userType: "Trainer",
        [Op.or]: [{ firstName: { [Op.like]: like } }, { lastName: { [Op.like]: like } }],
      },
      attributes: ["id", "firstName", "lastName", "email", "phone"],
      transaction: t,
    });
    if (trainers.length !== 1) {
      console.log(`Trainers matching "${nameArg}": ${trainers.length}`);
      for (const u of trainers) console.log(`  #${u.id} ${u.firstName || ""} ${u.lastName || ""} ${u.email || ""} ${u.phone || ""}`);
      throw new Error(trainers.length ? "More than one trainer matches. Use a fuller --trainer=\"First Last\"." : "No trainer found with that name (userType must be Trainer).");
    }
    const trainer = trainers[0];
    console.log(`Trainer: #${trainer.id} ${trainer.firstName || ""} ${trainer.lastName || ""}`);
    console.log(`Times (PKT, ${CLASS_MINUTES} min): ${STARTS.map((s) => `${s}-${endOf(s)}`).join(", ")}`);

    const profiles = await PreConsultationProfile.findAll({ transaction: t });
    const pickedIds = new Set();
    for (const p of profiles) {
      const ws = asJson(p.workoutSection, null);
      if (ws && Array.isArray(ws.preferredSlotIds)) ws.preferredSlotIds.forEach((id) => pickedIds.add(Number(id)));
    }

    for (let d = 0; d < DAYS.length; d++) {
      const day = DAYS[d];
      let time = await Time.findOne({ where: { day }, transaction: t });
      if (!time) {
        console.log(`\n${day}: no Times row, ${APPLY ? "creating" : "would create"} it`);
        if (APPLY) time = await Time.create({ day, status: 1 }, { transaction: t });
      }
      if (time) {
        const old = await Slot.findAll({ where: { TimeId: time.id }, transaction: t });
        if (old.length) {
          const oldIds = old.map((s) => s.id);
          const trialRows = await FreeTrailUsersSlots.count({ where: { slotId: { [Op.in]: oldIds } }, transaction: t });
          const trialPicks = oldIds.filter((id) => pickedIds.has(id)).length;
          console.log(`\n${day}: ${APPLY ? "removing" : "would remove"} ${old.length} existing class(es): ` +
            old.map((s) => `${s.start}${s.trainerId ? ` (trainer ${s.trainerId})` : ""}`).join(", ") +
            (trialRows || trialPicks ? `\n   in trial users' picks: ${trialPicks} class(es), ${trialRows} trial slot row(s)` : ""));
          if (APPLY) await Slot.destroy({ where: { id: { [Op.in]: oldIds } }, transaction: t });
        } else {
          console.log(`\n${day}: no existing classes`);
        }
      }
      for (let i = 0; i < STARTS.length; i++) {
        const r = routineFor(d, i);
        console.log(`  ${APPLY ? "+" : "would add"} ${STARTS[i]} - ${endOf(STARTS[i])}  ${r.type} / ${r.level}`);
        if (!APPLY) continue;
        await Slot.create({
          start: STARTS[i],
          end: endOf(STARTS[i]),
          trainerId: trainer.id,
          TimeId: time.id,
          status: "Upcoming Class",
          type: r.type,
          level: r.level,
          description: r.description,
        }, { transaction: t });
      }
    }

    if (APPLY) {
      await t.commit();
      console.log(`\nDONE. Monday–Saturday now have ${STARTS.length} classes a day, all with ${trainer.firstName}.`);
    } else {
      await t.rollback();
      console.log("\nPreview only, nothing changed. Run again with --apply to write.");
    }
  } catch (e) {
    await t.rollback();
    console.error("FAILED, nothing was changed:", e.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}

main();
