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

let configured = true;
const SavedLibraryPanel="saved-library";
const jsx=(type,props)=>({type,props});
let metadataLocale = "sr";
const metadataCopy = { sr: { savedTitle: "Sačuvano" }, en: { savedTitle: "Saved" }, ru: { savedTitle: "Сохранённое" } };
// The schedule can render using the root provider even when private HTTP is slow.
// No server auth or Convex module is available to the page in this harness.
const pageModule=load("app/(main)/saved/page.tsx",{
  "@/i18n/server": { getLocale: async () => metadataLocale },
  "@/lib/i18n/seo": { SITE_COPY: metadataCopy },
  "react/jsx-runtime":{jsx,jsxs:jsx},
  "@/components/saved/saved-library-panel":{SavedLibraryPanel},
  "@/lib/utils/env":{hasClerkEnv:()=>configured},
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
assert.equal(guest.props.children.props.returnPath,"/saved?date=2026-10-31");
assert.equal(guest.props.children.props.authEnabled,true);
configured=false;
const unavailable=await page({});
assert.equal(unavailable.props.children.type,SavedLibraryPanel);
assert.equal(unavailable.props.children.props.authEnabled,false);
assert.deepEqual(Object.keys(unavailable.props.children.props).sort(), ["authEnabled","returnPath"]);

let identity=null, venueReads=0, active=0, peak=0;
const guard=load("lib/auth/user-api.ts",{}, {Response});
const preview=load("app/api/user/favorite-venues/upcoming/route.ts",{
  "@/convex/_generated/api": {api:{venues:{getPublicVenuePage:"venues:getPublicVenuePage"}}},
  "@/lib/auth/user-api": guard,
  "@/lib/auth/user-api-server": {requireUserApiAccess:()=>guard.preflightUserApiAccess({authConfigured:true,getUserId:async()=>identity})},
  "@/lib/convex/public-id": load("lib/convex/public-id.ts",{}),
  "@/lib/events/public-date": {getPublicTodayKey:()=>"2026-10-31"},
  "@/lib/reports/request":{readSmallJson:async req=>req.json()},
  "@/lib/convex/server":{createAuthenticatedConvexHttpClient:async()=>({query:async(name,args)=>{
    assert.equal(name,"venues:getPublicVenuePage");assert.equal(args.upcomingLimit,1);assert.equal(args.historyLimit,1);
    venueReads++;active++;peak=Math.max(peak,active);await Promise.resolve();active--;
    if(args.id[0]==="b") throw Error("unavailable");
    if(args.id[0]==="c") return null;
    return {upcomingEvents:[{_id:"next-"+args.id,title:"Next event",date:"2026-11-01",time:"20:00",venue:"Venue",eventType:"live",description:"unneeded"}]};
  }})},
},{Response});
const request = ids=>preview.POST(new Request("https://eventzeka.com/api/user/favorite-venues/upcoming",{method:"POST",body:JSON.stringify(ids)}));
const ids = [..."abcde"].map(id=>id.repeat(32));
assert.equal((await request(ids.slice(0,4))).status,401);
identity="A";
for(const invalid of [[],ids,["bad"],[ids[0],ids[0]]]) assert.equal((await request(invalid)).status,400);
assert.equal(venueReads,0);
const res=await request(ids.slice(0,4));
assert.equal(res.status,200);
assert.match(res.headers.get("cache-control"),/no-store/);
const rows=await res.json();
assert.equal(rows[0].event._id,"next-"+ids[0]);
assert.equal(rows[0].event.description,undefined);
assert.equal(rows[1].failed,true);
assert.equal(rows[2].event,null);
assert.equal(rows[3].event.venueId,ids[3]);
assert.equal(venueReads,4);assert.ok(peak<=4);
console.log("QA passed: date context, private navigation, nonblocking Planner, authenticated bounded venue previews.");
