"use client";

import { createContext, useContext } from "react";
import { defaultTimeZone } from "@/lib/dates";

const TimeZoneContext = createContext(defaultTimeZone);
export const TimeZoneProvider = TimeZoneContext.Provider;
export const useTimeZone = () => useContext(TimeZoneContext);
