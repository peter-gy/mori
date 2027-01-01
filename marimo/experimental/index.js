/* Copyright 2026 Marimo. All rights reserved. */
import { makeHostContract } from "../contract.js";
import analysis from "./features/analysis.js";
import emit from "./features/emit.js";
export const features = [analysis, emit];
export const { Api, events } = makeHostContract(features);
