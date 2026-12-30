"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTaste } from "@/components/providers/taste-provider";
import { sendTravelMeasurement } from "@/lib/analytics/travel-client";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import type { MobileDiscoverEvent } from "@/lib/discover/mobile-event";
import { guestEventSnapshot, type GuestSavedEvent } from "@/lib/user-library/guest-saved-events";
import { failedSavedEventResult, saveEventSelection, type SetSavedEventResult } from "@/lib/user-library/saved-events-client";
import {
  choicesForScope, acknowledgeDiscoverSaves, claimGuestDiscoverSessions, discoverLikedIds, discoverSessionStorageKey, mergeGuestDiscoverSessions, readDiscoverSessions, markDiscoverCompletion, pendingDiscoverSaveIds,
  recordDiscoverChoice, restartDiscoverScope, undoDiscoverChoice,
  type DiscoverChoice, type DiscoverDayChoices, type DiscoverScope, type DiscoverSessions,
} from "@/lib/discover/swipe-session";

export function useDiscoverSelections({isLoaded,isSignedIn,userId}: {isLoaded:boolean;isSignedIn:boolean;userId:string|null}, events: readonly MobileDiscoverEvent[], active: boolean) {
  const {record}=useTaste();
  const visibleIds = useMemo(() => new Set(events.map(event => event._id)), [events]);
  const cancelled=useRef(new Set<string>());
  const [sessions,setSessions] = useState<DiscoverSessions>({});
  const [hydrated,setHydrated] = useState(false);
  const [loadedKey,setLoadedKey] = useState<string|null>(null);
  const [saving,setSaving] = useState(false);
  const [failedIds,setFailedIds] = useState<string[]>([]);
  const [retry,setRetry] = useState(0);
  const memory = useRef<DiscoverSessions>({});
  const partitions = useRef(new Map<string,DiscoverSessions>());
  const unpersisted = useRef<DiscoverSessions>({});
  const attempted = useRef(new Set<string>());
  const savingRef = useRef(false);
  const storageKey = discoverSessionStorageKey(isSignedIn?userId:null);
  const activeKey = useRef(storageKey);
  const sharedLikes = useRef(new Map<string, { date: string; token: string; result: Promise<SetSavedEventResult> }>());
  const {isLibraryLoaded,savedEventIds,privateSavedEventIds,setPrivateEvent,setSavedEvent,isEventPending,plans,live} = useUserLibrary();

  useEffect(()=>{
    if (!active || !isLoaded) return;
    if (activeKey.current !== storageKey) sharedLikes.current.clear();
    activeKey.current=storageKey; attempted.current.clear(); setFailedIds([]); unpersisted.current={};
    let next=partitions.current.get(storageKey) ?? {};
    try { next=readDiscoverSessions(localStorage.getItem(storageKey)); } catch {}
    if(isSignedIn && userId){
      const guestKey = discoverSessionStorageKey(null);
      try {
        next = claimGuestDiscoverSessions(localStorage, userId) ?? next;
      } catch {
        const guest = partitions.current.get(guestKey);
        if (guest) {
          next = mergeGuestDiscoverSessions(next, guest);
          unpersisted.current = next;
        }
      }
      partitions.current.delete(guestKey);
    }
    memory.current=next; partitions.current.set(storageKey,next); setSessions(next); setLoadedKey(storageKey); setHydrated(true);
    const onStorage=(event:StorageEvent)=>{
      if(event.key!==storageKey && event.key!==null)return;
      const value={...readDiscoverSessions(event.newValue),...unpersisted.current};
      memory.current=value;partitions.current.set(storageKey,value);setSessions(value);
    };
    window.addEventListener("storage",onStorage);
    return ()=>window.removeEventListener("storage",onStorage);
  },[active,isLoaded,isSignedIn,storageKey,userId]);

  const commit=useCallback((date:string,update:(day:DiscoverDayChoices|undefined)=>DiscoverDayChoices)=>{
    const key=activeKey.current;
    let latest=memory.current;
    try{latest=readDiscoverSessions(localStorage.getItem(key));}catch{ }
    latest={...latest,...unpersisted.current};
    const next={...latest,[date]:update(latest[date])};
    memory.current=next;partitions.current.set(key,next);setSessions(next);unpersisted.current[date]=next[date];
    try{localStorage.setItem(key,JSON.stringify(next));unpersisted.current={};}catch{ }
  },[]);
  const decide=useCallback((date:string,choice:DiscoverChoice,scope:DiscoverScope,scopeIds:readonly string[])=>{
    attempted.current.delete(choice.eventId);
    cancelled.current.delete(storageKey+choice.eventId);
    const event=events.find(item=>item._id===choice.eventId);
    sharedLikes.current.delete(choice.eventId);
    const target = event && choice.decision === "like" ? plans.find(event.date) : undefined;
    if (event && target) {
      // Send the live action immediately. Only this mounted deck may undo its own write.
      if (!target.plan?.ids.includes(event._id) && !live.pending.has(event._id)) {
        const result = setSavedEvent(event._id, true, event);
        if (target.plan) sharedLikes.current.set(event._id, { date: event.date, token: target.token, result });
      }
    } else if (choice.decision === "like") {
      // A private retry can outlive this deck. Preserve the civil date even for an overnight outing.
      const snapshot = guestEventSnapshot(event);
      if (snapshot) choice = { ...choice, snapshot };
      if (isLibraryLoaded && !privateSavedEventIds.has(choice.eventId) && !isEventPending(choice.eventId))
        choice = { ...choice, autoSave: true };
    }
    record({id:"swipe:"+choice.eventId,action:choice.decision,keys:event?.keys??[],date:event?.outingDate??date});
    sendTravelMeasurement({kind:"travel",stage:choice.decision,outcome:"ready",ms:0});
    commit(date, day => {
      const next = markDiscoverCompletion(recordDiscoverChoice(day,choice),scope,scopeIds);
      // Never replay a shared gesture in a private library or a later plan.
      return target ? { ...next, acknowledgedIds: [...(next.acknowledgedIds ?? []), choice.eventId] } : next;
    });
  },[commit,events,isEventPending,isLibraryLoaded,live.pending,plans,privateSavedEventIds,record,setSavedEvent,storageKey]);
  const complete=useCallback((date:string,scope:DiscoverScope)=>commit(date,day=>({...day,choices:day?.choices ?? [],completedScopes:[...new Set([...(day?.completedScopes ?? []),scope])]})),[commit]);

  useEffect(()=>{
    if(!active || !isLoaded || !hydrated || loadedKey!==storageKey || !isLibraryLoaded || savingRef.current || activeKey.current!==storageKey)return;
    const pending=pendingDiscoverSaveIds(sessions,new Set(),attempted.current);
    if(!pending.length)return;
    const confirmed = pending.filter(id => privateSavedEventIds.has(id));
    const missing = pending.filter(id => !privateSavedEventIds.has(id));
    const key=storageKey; pending.forEach(id=>attempted.current.add(id));savingRef.current=true;setSaving(true);
    const byId = new Map<string, MobileDiscoverEvent | GuestSavedEvent>(events.map(event => [event._id, event]));
    if (missing.some(id => !byId.has(id))) {
      for (const day of Object.values(sessions)) for (const {eventId, snapshot} of day.choices) {
        if (snapshot && !byId.has(eventId)) byId.set(eventId, snapshot);
      }
    }
    void saveEventSelection(missing, (id, saved) => activeKey.current === key
      ? setPrivateEvent(id, saved, byId.get(id))
      : Promise.resolve(failedSavedEventResult(id, "Authentication required.", true))
    ).then(result=>{
      const saved = [...confirmed, ...result.savedEventIds];
      if (activeKey.current===key) {
        for(const id of result.savedEventIds) if(cancelled.current.delete(key+id))void setPrivateEvent(id,false);
      }
      if(saved.length){
        let source=partitions.current.get(key) ?? {};
        try{source=readDiscoverSessions(localStorage.getItem(key));}catch{ }
        if(activeKey.current===key)source={...source,...unpersisted.current};
        const next=acknowledgeDiscoverSaves(source,saved);
        partitions.current.set(key,next);
        try{localStorage.setItem(key,JSON.stringify(next));if(activeKey.current===key)unpersisted.current={};}catch{if(activeKey.current===key)unpersisted.current=next;}
        if(activeKey.current===key){memory.current=next;setSessions(next);}
      }
      if(activeKey.current!==key)return;
      setFailedIds(previous=>[...new Set([...previous.filter(id=>!saved.includes(id)),...result.failedEventIds])]);
    }).catch(()=>{if(activeKey.current===key)setFailedIds(previous=>[...new Set([...previous,...missing])]);})
      .finally(()=>{savingRef.current=false;setSaving(false);});
  },[active,events,hydrated,isLoaded,loadedKey,isSignedIn,isLibraryLoaded,retry,setPrivateEvent,privateSavedEventIds,sessions,storageKey,userId,saving]);

  const retrySave=useCallback(()=>{attempted.current.clear();setFailedIds([]);setRetry(value=>value+1);},[]);
  const undoSharedLike = useCallback(async (id: string) => {
    const own = sharedLikes.current.get(id);
    if (!own) return true;
    const result = await own.result;
    if (activeKey.current !== storageKey || sharedLikes.current.get(id) !== own) return false;
    if (!result.success || plans.find(own.date)?.token !== own.token) return true;
    const removal = await setSavedEvent(id, false, { _id: id, date: own.date });
    return removal.success;
  }, [plans, setSavedEvent, storageKey]);
  const undo=useCallback((date:string,scope:DiscoverScope)=>{
    const last=choicesForScope(memory.current[date],scope,visibleIds).at(-1);
    if(!last)return;
    record({id:"swipe:"+last.eventId,action:"undo",keys:[]});
    if(last.decision==="like" && last.autoSave) {
      if(isEventPending(last.eventId) || (savingRef.current && !privateSavedEventIds.has(last.eventId)))cancelled.current.add(storageKey+last.eventId);
      else if(privateSavedEventIds.has(last.eventId))void setPrivateEvent(last.eventId,false);
    } else if (last.decision === "like") void undoSharedLike(last.eventId);
    commit(date,day=>undoDiscoverChoice(day,scope,visibleIds));
  },[commit,record,isEventPending,privateSavedEventIds,setPrivateEvent,storageKey,undoSharedLike,visibleIds]);
  const restart=useCallback((date:string,scope:DiscoverScope)=>{
    const previous=choicesForScope(memory.current[date],scope,visibleIds);
    record(...previous.map(choice=>({id:"swipe:"+choice.eventId,action:"undo" as const,keys:[]})));
    commit(date,day=>restartDiscoverScope(day,scope,visibleIds));
  },[commit,record,visibleIds]);
  const removeLike=useCallback(async(date:string,eventId:string)=>{
    const key=activeKey.current;
    const ownSave=memory.current[date]?.choices.find(item=>item.eventId===eventId)?.autoSave;
    if(ownSave && privateSavedEventIds.has(eventId)){
      const result=await setPrivateEvent(eventId,false);
      if(!result.success || activeKey.current!==key)return false;
    } else if (!ownSave && (!await undoSharedLike(eventId) || activeKey.current!==key)) return false;
    commit(date,day=>({...day,choices:(day?.choices ?? []).map(choice=>choice.eventId===eventId?{...choice,decision:"skip",snapshot:undefined}:choice),completedScopes:day?.completedScopes ?? []}));
    const item = events.find(event=>event._id===eventId);
    record({id:"swipe:"+eventId,action:"skip",date:item?.outingDate??date,keys:item?.keys??[]});
    attempted.current.delete(eventId);
    return true;
  },[commit,events,record,privateSavedEventIds,setPrivateEvent,undoSharedLike]);
  const acknowledged=new Set(Object.values(sessions).flatMap(day=>day.acknowledgedIds ?? []));
  const likedIds=new Set(discoverLikedIds(sessions));
  const ready=active && isLoaded && hydrated && loadedKey===storageKey && activeKey.current===storageKey;
  return {visibleIds,sessions:ready?sessions:{},hydrated:ready,saving,failedIds:ready?failedIds.filter(id=>likedIds.has(id)):[],retrySave,decide,complete,undo,restart,removeLike,isEventPending,
    isLiveDate:(date:string)=>live.days.some(day=>day.date===date),
    areConfirmed:(ids:readonly string[])=>ids.every(id=>acknowledged.has(id) && !live.pending.has(id)),
    areSaved:(ids:readonly string[])=>isLibraryLoaded && ids.every(id=>savedEventIds.has(id))};
}
