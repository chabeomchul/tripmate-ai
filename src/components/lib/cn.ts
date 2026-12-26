import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
// 조건부 클래스를 합치고, 충돌하는 Tailwind 클래스는 뒤에 온 것만 남긴다.
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
