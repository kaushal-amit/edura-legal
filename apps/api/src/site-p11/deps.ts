import { checkDependencies, type DependencyStatus } from '../health/dependencies.js';
export const dependenciesOk = (): Promise<DependencyStatus> => checkDependencies(2000);
