"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTaste } from "@/components/providers/taste-provider";
import { sendTravelMeasurement } from "@/lib/analytics/travel-client";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import {
  choicesForScope, acknowledgeDiscoverSaves, claimGuestDiscoverSessions, discoverLikedIds, discoverSessionStorageKey, mergeGuestDiscoverSessions, readDiscoverSessions, markDiscoverCompletion, pendingDiscoverSaveIds,
  recordDiscoverChoice, restartDiscoverScope, undoDiscoverChoice,
  type DiscoverChoice, type DiscoverDayChoices, type DiscoverScope, type DiscoverSessions,
} from "@/lib/discover/swipe-session";

export function useDiscoverSelections({isLoaded,isSignedIn,userId}: {isLoaded:boolean;isSignedIn:boolean;userId:string|null}, events: readonly { _id: string;keys?:string[];outingDate?:string }[], active: boolean) {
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
  const {isLibraryLoaded,savedEventIds,saveEvents,setSavedEvent,isEventPending} = useUserLibrary();

  useEffect(()=>{
    if (!active || !isLoaded) return;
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
    if(choice.decision==="like" && isLibraryLoaded && !savedEventIds.has(choice.eventId) && !isEventPending(choice.eventId))
      choice={...choice,autoSave:true};
    record({id:"swipe:"+choice.eventId,action:choice.decision,keys:event?.keys??[],date:event?.outingDate??date});
    sendTravelMeasurement({kind:"travel",stage:choice.decision,outcome:"ready",ms:0});
    commit(date,day=>markDiscoverCompletion(recordDiscoverChoice(day,choice),scope,scopeIds));
  },[commit,events,isEventPending,isLibraryLoaded,record,savedEventIds,storageKey]);
  const complete=useCallback((date:string,scope:DiscoverScope)=>commit(date,day=>({...day,choices:day?.choices ?? [],completedScopes:[...new Set([...(day?.completedScopes ?? []),scope])]})),[commit]);

  useEffect(()=>{
    if(!active || !isLoaded || !hydrated || loadedKey!==storageKey || !isLibraryLoaded || savingRef.current || activeKey.current!==storageKey)return;
    const pending=pendingDiscoverSaveIds(sessions,new Set(),attempted.current);
    if(!pending.length)return;
    const confirmed = pending.filter(id => savedEventIds.has(id));
    const missing = pending.filter(id => !savedEventIds.has(id));
    const key=storageKey; pending.forEach(id=>attempted.current.add(id));savingRef.current=true;setSaving(true);
    void saveEvents(missing, events).then(result=>{
      const saved = [...confirmed, ...result.savedEventIds];
      if (activeKey.current===key) {
        for(const id of result.savedEventIds) if(cancelled.current.delete(key+id))void setSavedEvent(id,false);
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
  },[active,events,hydrated,isLoaded,loadedKey,isSignedIn,isLibraryLoaded,retry,saveEvents,setSavedEvent,savedEventIds,sessions,storageKey,userId,saving]);

  const retrySave=useCallback(()=>{attempted.current.clear();setFailedIds([]);setRetry(value=>value+1);},[]);
  const undo=useCallback((date:string,scope:DiscoverScope)=>{
    const last=choicesForScope(memory.current[date],scope,visibleIds).at(-1);
    if(!last)return;
    record({id:"swipe:"+last.eventId,action:"undo",keys:[]});
    if(last.decision==="like" && last.autoSave) {
      if(isEventPending(last.eventId) || (savingRef.current && !savedEventIds.has(last.eventId)))cancelled.current.add(storageKey+last.eventId);
      else if(savedEventIds.has(last.eventId))void setSavedEvent(last.eventId,false);
    }
    commit(date,day=>undoDiscoverChoice(day,scope,visibleIds));
  },[commit,record,isEventPending,savedEventIds,setSavedEvent,storageKey,visibleIds]);
  const restart=useCallback((date:string,scope:DiscoverScope)=>{
    const previous=choicesForScope(memory.current[date],scope,visibleIds);
    record(...previous.map(choice=>({id:"swipe:"+choice.eventId,action:"undo" as const,keys:[]})));
    commit(date,day=>restartDiscoverScope(day,scope,visibleIds));
  },[commit,record,visibleIds]);
  const removeLike=useCallback(async(date:string,eventId:string)=>{
    const key=activeKey.current;
    const ownSave=memory.current[date]?.choices.find(item=>item.eventId===eventId)?.autoSave;
    if(ownSave && savedEventIds.has(eventId)){
      const result=await setSavedEvent(eventId,false);
      if(!result.success || activeKey.current!==key)return false;
    }
    commit(date,day=>({...day,choices:(day?.choices ?? []).map(choice=>choice.eventId===eventId?{...choice,decision:"skip"}:choice),completedScopes:day?.completedScopes ?? []}));
    const item = events.find(event=>event._id===eventId);
    record({id:"swipe:"+eventId,action:"skip",date:item?.outingDate??date,keys:item?.keys??[]});
    attempted.current.delete(eventId);
    return true;
  },[commit,events,record,savedEventIds,setSavedEvent]);
  const acknowledged=new Set(Object.values(sessions).flatMap(day=>day.acknowledgedIds ?? []));
  const likedIds=new Set(discoverLikedIds(sessions));
  const ready=active && isLoaded && hydrated && loadedKey===storageKey && activeKey.current===storageKey;
  return {visibleIds,sessions:ready?sessions:{},hydrated:ready,saving,failedIds:ready?failedIds.filter(id=>likedIds.has(id)):[],retrySave,decide,complete,undo,restart,removeLike,isEventPending,
    areConfirmed:(ids:readonly string[])=>ids.every(id=>acknowledged.has(id)),
    areSaved:(ids:readonly string[])=>isLibraryLoaded && ids.every(id=>savedEventIds.has(id))};
}
