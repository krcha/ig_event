import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function load(path, imports, globals = {}) {
  const vmModule = {exports:{}};
  const code = ts.transpileModule(readFileSync(path,"utf8"), {compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
  runInNewContext(code, {exports:vmModule.exports,require(name) {if(name in imports)return imports[name];throw Error(`Unexpected dependency: ${name}`);}, URL, Set, Date, Promise, ...globals});
  return vmModule.exports;
}
const localeConfig = load("i18n/config.ts", {});
const nav=load("lib/navigation/mobile-navigation.ts",{"../../i18n/config.ts":localeConfig});
for(const [href,expected] of [["/","/?month=2026-10&day=2026-10-31"],["/discover","/discover?date=2026-10-31"],["/map","/map"],["/saved","/saved?date=2026-10-31"]]) {
  assert.equal(nav.getMobileNavigationHref(href,"2026-10-31"),expected);
  assert.equal(nav.getMobileNavigationHref(href,null),href);
}
assert.equal(nav.getMobileNavigationHref("/saved","not-a-date"),"/saved");
assert.equal(nav.getMobileNavigationHref("/admin","2026-10-31"),"/admin");
for(const href of ["/","/discover?date=2026-10-31","/map?date=2026-10-31"]) assert.equal(nav.canPrefetchMobileNavigation(href),true);
for(const href of ["/saved","/saved?date=2026-10-31","/admin","/you"]) assert.equal(nav.canPrefetchMobileNavigation(href),false,"Private routes must not be prefetched across account changes.");
for (const prefix of localeConfig.LOCALES.filter(value => value !== "sr").map(value => `/${value}`)) {
  assert.equal(nav.getMobileNavigationHref(prefix, "2026-10-31"), `${prefix}?month=2026-10&day=2026-10-31`);
  assert.equal(nav.getMobileNavigationHref(`${prefix}/discover`, "2026-10-31"), `${prefix}/discover?date=2026-10-31`);
  assert.equal(nav.getMobileNavigationHref(`${prefix}/saved`, "2026-10-31"), `${prefix}/saved?date=2026-10-31`);
  assert.equal(nav.getMobileNavigationHref(`${prefix}/map`, "2026-10-31"), `${prefix}/map`);
  for (const page of ["", "/discover", "/map", "/next"]) assert.equal(nav.canPrefetchMobileNavigation(`${prefix}${page}`), true);
  for (const page of ["/saved", "/admin", "/you"]) assert.equal(nav.canPrefetchMobileNavigation(`${prefix}${page}`), false);
}

{
  const origin = "https://eventzeka.com";
  const history = { length: 3, state: { existing: true }, replaceState(next) { this.state = next; } };
  const window = { location: new URL("/de/venues/directory?q=jazz&page=2", origin), history };
  const back = load("lib/navigation/page-back.ts", { "../../i18n/config.ts": localeConfig }, { window });
  const venue = new URL("/de/venues/club", origin);
  const event = new URL("/de/events/live", origin);
  assert.equal(back.canGoBackInApp(), false, "A direct visit must not leave the app.");
  const target = back.pendingPageBack(venue.href);
  window.location = venue;
  back.markPageBack(target);
  const venueState = history.state;
  assert.ok(venueState.existing && back.canGoBackInApp());
  const next = back.pendingPageBack(event.href);
  window.location = event;
  assert.equal(back.canGoBackInApp(), false, "A previous marker cannot authorize a different page.");
  back.markPageBack(next);
  assert.ok(back.canGoBackInApp());
  history.state = venueState;
  window.location = venue;
  assert.ok(back.canGoBackInApp(), "Returning to a venue preserves its own previous entry.");
  for (const [previous, expected] of [
    ["/de/venues/directory?q=jazz&page=2", true], ["/de/events/live", true], ["/de/map?date=2026-12-20", true],
    ["/de/saved", true], ["/de/sign-in", false], ["/admin", false], ["/de/venues/club#posts", false],
    ["/fr/venues/directory", false], ["https://outside.invalid/de/map", false],
  ]) {
    window.navigation = { currentEntry: { index: 1 }, entries: () => [{ url: new URL(previous, origin).href }, { url: venue.href }] };
    assert.equal(back.canGoBackInApp(), expected, previous);
  }
  window.navigation.currentEntry.index = 0;
  assert.equal(back.canGoBackInApp(), false);
}

let configured=true, identity=null, privateReads=0, venueReads=0, active=0, peak=0, failVenue=false;
let library={savedEventIds:[],savedEvents:[],favoriteVenueIds:[],favoriteVenues:[]};
const SavedLibraryPanel="saved-library", SignInPromptCard="sign-in-prompt";
const jsx=(type,props)=>({type,props});
let metadataLocale = "sr";
const metadataCopy = { sr: { savedTitle: "Sačuvano" }, en: { savedTitle: "Saved" }, ru: { savedTitle: "Сохранённое" } };
const pageModule=load("app/(main)/saved/page.tsx",{
  "@/i18n/server": { getLocale: async () => metadataLocale },
  "@/lib/i18n/seo": { SITE_COPY: metadataCopy },
  "react/jsx-runtime":{jsx,jsxs:jsx},
  "@clerk/nextjs/server":{auth:async()=>({userId:identity})},
  "@/components/saved/saved-library-panel":{SavedLibraryPanel,SignInPromptCard},
  "@/lib/utils/env":{hasClerkEnv:()=>configured},
  "@/lib/events/public-date":{getPublicTodayKey:()=>"2026-10-31"},
  "@/lib/events/event-time":{resolveEventTimeDisplay:({time})=>({source:time?"event":"unknown",dayPeriod:time?"evening":"unknown",label:time||"Time not announced",startLabel:time})},
  "@/lib/convex/server":{createAuthenticatedConvexHttpClient:async()=>({query:async(name,args)=>{
    if(name==="users:getMyLibrary"){privateReads++;return library;}
    assert.equal(name,"venues:getPublicVenuePage");assert.equal(args.upcomingLimit,1);assert.equal(args.historyLimit,1);
    venueReads++;active++;peak=Math.max(peak,active);await Promise.resolve();active--;
    if(failVenue)throw Error("venue unavailable");
    return {upcomingEvents:[{_id:`next-${args.id}`,title:"Next event",date:"2026-11-01",time:"20:00",venue:"Venue",eventType:"live"}]};
  }})},
});
const page = pageModule.default;
for (const locale of ["sr", "en", "ru"]) {
  metadataLocale = locale;
  const metadata = await pageModule.generateMetadata();
  assert.equal(metadata.title, metadataCopy[locale].savedTitle);
  assert.equal(metadata.robots.index, false);
  assert.equal(metadata.robots.follow, false);
}
const guest=await page({searchParams:Promise.resolve({date:"2026-10-31"})});
assert.equal(guest.props.children.type,SavedLibraryPanel,"Guests must receive the local Saved library without any private server read.");
assert.equal(guest.props.children.props.returnPath,"/saved?date=2026-10-31");assert.equal(privateReads,0);assert.equal(venueReads,0);
configured=false;
const unavailable=await page({});assert.equal(unavailable.props.children.type,SavedLibraryPanel);assert.equal(unavailable.props.children.props.authEnabled,false);assert.equal(privateReads,0);
configured=true;identity="real-account";
let signedIn=await page({});assert.equal(signedIn.props.children.type,SavedLibraryPanel);assert.equal(privateReads,1);assert.equal(venueReads,0,"No favourite venues must mean no city-wide upcoming scan.");
library={savedEventIds:["kept"],savedEvents:[{_id:"kept",title:"Kept",date:"2026-10-31",venue:"Venue",time:"21:00",eventType:"live"}],favoriteVenueIds:Array.from({length:9},(_,i)=>`venue-${i}`),favoriteVenues:[]};
signedIn=await page({});assert.equal(venueReads,9);assert.ok(peak<=4);assert.equal(signedIn.props.children.props.initialSavedEvents[0]._id,"kept");assert.equal(signedIn.props.children.props.upcomingEvents.length,10);
failVenue=true;signedIn=await page({});assert.equal(signedIn.props.children.props.initialSavedEvents[0]._id,"kept","A next-event lookup failure must not discard the authenticated saved library.");assert.ok(signedIn.props.children.props.initialError);
console.log("QA passed: mobile navigation date context, public-only intent prefetch, persistent guest Saved library, authenticated library, and bounded favourite reads.");
