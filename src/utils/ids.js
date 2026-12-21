import mongoose from "mongoose";
import { HttpError } from "./httpError.js";

export const isObjectId = (v) => typeof v === "string" && mongoose.isValidObjectId(v) && String(v).length === 24;

export const assertObjectId = (v, label = "id") => {
  if (!isObjectId(v)) throw new HttpError(404, `${label} not found`);
  return v;
};
