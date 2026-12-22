import { api, rooms, storage } from '../services';
import { createQuickStore } from './quickStore';

export const useQuickStore = createQuickStore({ storage, rooms, api });
