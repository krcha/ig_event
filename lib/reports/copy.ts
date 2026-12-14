import type { Locale } from "@/i18n/config";
import type { ReportReason } from "./issues";

export const reasons = {
  sr: {
    time: "Netačan datum ili vreme", cancelled: "Otkazano", rescheduled: "Odloženo ili pomereno",
    soldOut: "Rasprodato", price: "Cena ulaznice", address: "Mesto ili adresa",
    hours: "Radno vreme", closed: "Lokal je zatvoren", duplicate: "Duplikat", other: "Drugo",
  },
  en: {
    time: "Incorrect date or time", cancelled: "Cancelled", rescheduled: "Postponed or rescheduled",
    soldOut: "Sold out", price: "Ticket price", address: "Venue or address",
    hours: "Opening hours", closed: "Venue closed", duplicate: "Duplicate", other: "Other",
  },
  ru: {
    time: "Неверная дата или время", cancelled: "Отменено", rescheduled: "Перенесено",
    soldOut: "Билеты распроданы", price: "Цена билета", address: "Место или адрес",
    hours: "Часы работы", closed: "Заведение закрыто", duplicate: "Дубликат", other: "Другое",
  },
} satisfies Record<Locale, Record<ReportReason, string>>;

export const reportCopy = {
  sr: {
    report: "Prijavi grešku", reason: "Šta nije u redu?", detail: "Šta treba ispraviti i gde to možemo da proverimo?",
    hint: "Dodaj objašnjenje ili link do objave organizatora. Bez ličnih podataka.",
    submit: "Pošalji na proveru", pending: "Slanje…", done: "Hvala! Prijava je poslata na proveru.",
    failed: "Slanje nije uspelo. Pokušaj ponovo.", limited: "Previše prijava. Pokušaj kasnije.",
    unavailable: "Ova stranica više nije dostupna.", invalid: "Unesi bar 8 znakova objašnjenja.",
  },
  en: {
    report: "Report an error", reason: "What’s wrong?", detail: "What should change and where can we check it?",
    hint: "Add details or a link to the organizer’s announcement. Leave out personal information.",
    submit: "Send for review", pending: "Sending…", done: "Thank you! Your report has been sent for review.",
    failed: "Could not send. Please try again.", limited: "Too many reports. Try again later.",
    unavailable: "This page is no longer available.", invalid: "Please enter at least 8 characters of detail.",
  },
  ru: {
    report: "Сообщить об ошибке", reason: "Что не так?", detail: "Что нужно исправить и где это можно проверить?",
    hint: "Добавьте описание или ссылку на объявление организатора. Не указывайте личные данные.",
    submit: "Отправить на проверку", pending: "Отправка…", done: "Спасибо! Сообщение отправлено на проверку.",
    failed: "Не удалось отправить. Повторите попытку.", limited: "Слишком много сообщений. Попробуйте позже.",
    unavailable: "Эта страница больше недоступна.", invalid: "Введите не менее 8 знаков.",
  },
};
