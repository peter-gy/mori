/* Copyright 2026 Marimo. All rights reserved. */
import { makeHostContract } from "./contract.js";
import * as Experimental from "./experimental/index.js";
import breakpoints from "./marimo/breakpoints.js";
import configuration from "./marimo/configuration.js";
export { defineHostExtension } from "./marimo/defineHostExtension.js";
export const extensions = [breakpoints, configuration];
export const features = [...Experimental.features, ...extensions];
export const { Api, events } = makeHostContract(features);
